import { randomUUID } from 'node:crypto';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { VideoProcessingOutbox } from '../entities/video-processing-outbox.entity';
import { Video } from '../entities/video.entity';
import { VideoStatus } from '../entities/video-status.enum';
import { VideoStorageService } from '../storage/video-storage.service';
import { VideosService } from '../videos.service';
import { VideoProcessingStateService } from './video-processing-state.service';
import {
  SAFE_PROCESSING_FAILURE_REASON,
  VIDEO_PROCESSING_REQUESTED,
} from './video-processing.events';

const ENTITIES = [
  User,
  Channel,
  RefreshToken,
  VerificationToken,
  Video,
  VideoProcessingOutbox,
];

describe('Video processing persistence (integration)', () => {
  let dataSource: DataSource;
  let users: Repository<User>;
  let videos: Repository<Video>;
  let outbox: Repository<VideoProcessingOutbox>;
  let processingState: VideoProcessingStateService;
  let videosService: VideosService;

  beforeAll(async () => {
    dataSource = createTestDataSource(ENTITIES);
    await dataSource.initialize();
    users = dataSource.getRepository(User);
    videos = dataSource.getRepository(Video);
    outbox = dataSource.getRepository(VideoProcessingOutbox);
    processingState = new VideoProcessingStateService(dataSource);
    videosService = new VideosService(dataSource, {} as VideoStorageService);
  });

  afterAll(async () => {
    await dataSource.query('DELETE FROM "video_processing_outbox"');
    await dataSource.query('DELETE FROM "videos"');
    await cleanAllTables(dataSource);
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await dataSource.query('DELETE FROM "video_processing_outbox"');
    await dataSource.query('DELETE FROM "videos"');
    await cleanAllTables(dataSource);
  });

  async function createOwner(): Promise<User> {
    return users.save(
      users.create({
        email: `processing_${randomUUID()}@example.com`,
        password: 'hashed',
      }),
    );
  }

  async function createQueuedVideo(): Promise<Video> {
    const owner = await createOwner();
    const channel = await dataSource.getRepository(Channel).save(
      dataSource.getRepository(Channel).create({
        name: 'Processing owner',
        nickname: `processing_${randomUUID()}`,
        user_id: owner.id,
      }),
    );
    const video = await videos.save(
      videos.create({
        channel_id: channel.id,
        status: VideoStatus.QUEUED,
        original_object_key: `private/${randomUUID()}/original`,
        file_size: '32',
      }),
    );
    await outbox.save(
      outbox.create({
        video_id: video.id,
        event_type: VIDEO_PROCESSING_REQUESTED,
        payload: { videoId: video.id, objectKey: video.original_object_key },
        published_at: new Date(),
      }),
    );
    return video;
  }

  it('should persist all media metadata before marking the video ready and ignore duplicate completion', async () => {
    const video = await createQueuedVideo();
    const started = await processingState.beginProcessing(video.id);
    expect(started?.status).toBe(VideoStatus.PROCESSING);
    expect(started?.processing_attempts).toBe(1);

    const completedEvent = {
      videoId: video.id,
      objectKey: video.original_object_key,
      durationSeconds: 12.5,
      width: 640,
      height: 360,
      format: 'mp4',
      thumbnailObjectKey: `private/${video.id}/thumbnail.jpg`,
    };
    await processingState.consumeCompleted(completedEvent);
    await processingState.consumeCompleted(completedEvent);

    const ready = await videos.findOneByOrFail({ id: video.id });
    expect(ready).toMatchObject({
      status: VideoStatus.READY,
      duration_seconds: '12.5',
      width: 640,
      height: 360,
      format: 'mp4',
      thumbnail_object_key: `private/${video.id}/thumbnail.jpg`,
      failure_reason: null,
    });
  });

  it('should mark only exhausted failures and reset the event when an owner retries', async () => {
    const video = await createQueuedVideo();
    await processingState.beginProcessing(video.id);
    await processingState.consumeFailed(
      {
        videoId: video.id,
        attempt: 2,
        failureReason: 'private error details',
      },
      3,
    );
    expect((await videos.findOneByOrFail({ id: video.id })).status).toBe(
      VideoStatus.PROCESSING,
    );

    await processingState.consumeFailed(
      {
        videoId: video.id,
        attempt: 3,
        failureReason: 'private error details',
      },
      3,
    );
    const failed = await videos.findOneByOrFail({ id: video.id });
    expect(failed.status).toBe(VideoStatus.FAILED);
    expect(failed.failure_reason).toBe(SAFE_PROCESSING_FAILURE_REASON);

    await videosService.transitionStatus(video.id, VideoStatus.QUEUED);
    const retried = await videos.findOneByOrFail({ id: video.id });
    const resetOutbox = await outbox.findOneByOrFail({ video_id: video.id });
    expect(retried.status).toBe(VideoStatus.QUEUED);
    expect(retried.failure_reason).toBeNull();
    expect(resetOutbox.published_at).toBeNull();
  });
});
