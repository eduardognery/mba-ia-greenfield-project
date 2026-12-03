import { randomUUID } from 'node:crypto';
import { DataSource, Repository } from 'typeorm';
import { Channel } from '../../channels/entities/channel.entity';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { VideoProcessingOutbox } from './video-processing-outbox.entity';
import { Video } from './video.entity';
import { VideoStatus } from './video-status.enum';
import { VideosService } from '../videos.service';
import { VideoStorageService } from '../storage/video-storage.service';

const ALL_ENTITIES = [
  User,
  Channel,
  RefreshToken,
  VerificationToken,
  Video,
  VideoProcessingOutbox,
];

describe('VideoProcessingOutbox entity (integration)', () => {
  let dataSource: DataSource;
  let userRepository: Repository<User>;
  let videoRepository: Repository<Video>;
  let outboxRepository: Repository<VideoProcessingOutbox>;
  let videosService: VideosService;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    userRepository = dataSource.getRepository(User);
    videoRepository = dataSource.getRepository(Video);
    outboxRepository = dataSource.getRepository(VideoProcessingOutbox);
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

  async function createVideo(status = VideoStatus.UPLOADED): Promise<Video> {
    const owner = await userRepository.save(
      userRepository.create({
        email: `outbox_${randomUUID()}@example.com`,
        password: 'hashed',
      }),
    );
    const channel = await dataSource.getRepository(Channel).save(
      dataSource.getRepository(Channel).create({
        name: 'Outbox owner',
        nickname: `outbox_${randomUUID()}`,
        user_id: owner.id,
      }),
    );

    return videoRepository.save(
      videoRepository.create({
        channel_id: channel.id,
        status,
        original_object_key: `private/${randomUUID()}/original`,
      }),
    );
  }

  function createOutbox(video: Video, published_at: Date | null) {
    return outboxRepository.create({
      video_id: video.id,
      event_type: 'video.processing.requested',
      payload: { videoId: video.id, objectKey: video.original_object_key },
      published_at,
    });
  }

  it('should enforce one logical outbox record per video', async () => {
    const video = await createVideo();
    await outboxRepository.save(createOutbox(video, null));

    await expect(
      outboxRepository.save(createOutbox(video, null)),
    ).rejects.toThrow();
  });

  it('should create a partial index for unpublished reconciliation', async () => {
    const indexes = await dataSource.query<
      { indexname: string; indexdef: string }[]
    >(
      `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'video_processing_outbox'`,
    );
    const unpublishedIndex = indexes.find(
      ({ indexname }) =>
        indexname === 'IDX_video_processing_outbox_unpublished_created_at',
    );

    expect(unpublishedIndex?.indexdef).toContain('published_at IS NULL');
  });

  it('should return only unpublished processing requests in creation order', async () => {
    const unpublishedVideo = await createVideo();
    const publishedVideo = await createVideo();
    await outboxRepository.save(createOutbox(unpublishedVideo, null));
    await outboxRepository.save(createOutbox(publishedVideo, new Date()));

    const unpublished = await videosService.findUnpublishedProcessingRequests();

    expect(unpublished).toHaveLength(1);
    expect(unpublished[0].video_id).toBe(unpublishedVideo.id);
    expect(unpublished[0].payload).toEqual({
      videoId: unpublishedVideo.id,
      objectKey: unpublishedVideo.original_object_key,
    });
  });

  it('should commit the queued status and outbox record together', async () => {
    const video = await createVideo();

    const queued = await videosService.transitionStatus(
      video.id,
      VideoStatus.QUEUED,
    );
    const outbox = await outboxRepository.findOneBy({ video_id: video.id });

    expect(queued.status).toBe(VideoStatus.QUEUED);
    expect(outbox?.published_at).toBeNull();
    expect(outbox?.payload).toEqual({
      videoId: video.id,
      objectKey: video.original_object_key,
    });
  });

  it('should roll back the queued status when outbox persistence fails', async () => {
    const video = await createVideo();
    await dataSource.query(
      `ALTER TABLE "video_processing_outbox" ADD CONSTRAINT "CHK_test_reject_video_outbox" CHECK ("event_type" <> 'video.processing.requested')`,
    );

    try {
      await expect(
        videosService.transitionStatus(video.id, VideoStatus.QUEUED),
      ).rejects.toThrow();
    } finally {
      await dataSource.query(
        `ALTER TABLE "video_processing_outbox" DROP CONSTRAINT "CHK_test_reject_video_outbox"`,
      );
    }

    const unchanged = await videoRepository.findOneBy({ id: video.id });
    const outbox = await outboxRepository.findOneBy({ video_id: video.id });

    expect(unchanged?.status).toBe(VideoStatus.UPLOADED);
    expect(outbox).toBeNull();
  });

  it('should reset an existing published request when a failed video is retried', async () => {
    const video = await createVideo(VideoStatus.FAILED);
    await outboxRepository.save(createOutbox(video, new Date()));

    await videosService.transitionStatus(video.id, VideoStatus.QUEUED);

    const resetOutbox = await outboxRepository.findOneBy({
      video_id: video.id,
    });
    expect(resetOutbox?.published_at).toBeNull();
  });
});
