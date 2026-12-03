import { Test, type TestingModule } from '@nestjs/testing';
import { DataSource, EntityManager } from 'typeorm';
import { VideoProcessingOutbox } from './entities/video-processing-outbox.entity';
import { Video } from './entities/video.entity';
import { VideoStatus } from './entities/video-status.enum';
import { InvalidVideoStatusTransitionError } from './errors/invalid-video-status-transition.error';
import { VideoNotFoundException } from './errors/video-not-found.exception';
import { VideosService } from './videos.service';
import { VideoStorageService } from './storage/video-storage.service';

describe('VideosService', () => {
  let testingModule: TestingModule;

  async function createService(status: VideoStatus, videoExists = true) {
    const video = Object.assign(new Video(), {
      id: 'video-id',
      channel_id: 'channel-id',
      status,
      original_object_key: 'private/video-id/original',
    });
    const outbox = Object.assign(new VideoProcessingOutbox(), {
      video_id: video.id,
      event_type: 'video.processing.requested',
      payload: { videoId: video.id, objectKey: video.original_object_key },
      published_at: new Date(),
    });
    const videoRepository = {
      findOne: jest.fn().mockResolvedValue(videoExists ? video : null),
      save: jest.fn((value: Video) => Promise.resolve(value)),
    };
    const outboxRepository = {
      findOneBy: jest.fn().mockResolvedValue(null),
      create: jest.fn((value: Partial<VideoProcessingOutbox>) => value),
      save: jest.fn((value: VideoProcessingOutbox) => Promise.resolve(value)),
    };
    const manager = {
      getRepository: jest.fn(
        (entity: typeof Video | typeof VideoProcessingOutbox) =>
          entity === Video ? videoRepository : outboxRepository,
      ),
    } as unknown as EntityManager;
    const transaction = jest.fn(
      (callback: (manager: EntityManager) => Promise<Video>) =>
        callback(manager),
    );
    const dataSource = { transaction } as unknown as DataSource;

    testingModule = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: VideoStorageService, useValue: {} },
        { provide: DataSource, useValue: dataSource },
      ],
    }).compile();

    return {
      service: testingModule.get(VideosService),
      video,
      videoRepository,
      outbox,
      outboxRepository,
      transaction,
    };
  }

  afterEach(async () => {
    await testingModule?.close();
  });

  it.each([
    [VideoStatus.DRAFT, VideoStatus.UPLOADING],
    [VideoStatus.UPLOADING, VideoStatus.UPLOADED],
    [VideoStatus.UPLOADED, VideoStatus.QUEUED],
    [VideoStatus.QUEUED, VideoStatus.PROCESSING],
    [VideoStatus.PROCESSING, VideoStatus.READY],
    [VideoStatus.PROCESSING, VideoStatus.FAILED],
    [VideoStatus.FAILED, VideoStatus.QUEUED],
  ])('should allow transition from %s to %s', async (from, to) => {
    const { service, video, videoRepository, outboxRepository, transaction } =
      await createService(from);

    const result = await service.transitionStatus(video.id, to);

    expect(transaction).toHaveBeenCalledTimes(1);
    expect(videoRepository.findOne).toHaveBeenCalledWith({
      where: { id: video.id },
      lock: { mode: 'pessimistic_write' },
    });
    expect(videoRepository.save).toHaveBeenCalledTimes(1);
    expect(result.status).toBe(to);
    expect(outboxRepository.save).toHaveBeenCalledTimes(
      to === VideoStatus.QUEUED ? 1 : 0,
    );
  });

  it('should reject an invalid transition without persisting a change', async () => {
    const { service, video, videoRepository, outboxRepository } =
      await createService(VideoStatus.READY);

    await expect(
      service.transitionStatus(video.id, VideoStatus.UPLOADING),
    ).rejects.toBeInstanceOf(InvalidVideoStatusTransitionError);

    expect(videoRepository.save).not.toHaveBeenCalled();
    expect(outboxRepository.save).not.toHaveBeenCalled();
  });

  it('should throw a domain not-found exception for an unknown video', async () => {
    const { service, video, videoRepository } = await createService(
      VideoStatus.DRAFT,
      false,
    );

    await expect(
      service.transitionStatus(video.id, VideoStatus.UPLOADING),
    ).rejects.toBeInstanceOf(VideoNotFoundException);

    expect(videoRepository.save).not.toHaveBeenCalled();
  });
});
