import { getQueueToken } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { VideoProcessingOutbox } from '../entities/video-processing-outbox.entity';
import { VideoProcessingPublisher } from './video-processing-publisher';
import { VIDEO_PROCESSING_QUEUE } from './video-processing.events';

describe('VideoProcessingPublisher', () => {
  let moduleRef: TestingModule;
  let publisher: VideoProcessingPublisher;
  let queue: { add: jest.Mock; getJob: jest.Mock };
  let repository: { find: jest.Mock; update: jest.Mock };

  beforeEach(async () => {
    const outbox = Object.assign(new VideoProcessingOutbox(), {
      id: 'outbox-1',
      video_id: 'video-1',
      event_type: 'video.processing.requested',
      payload: { videoId: 'video-1', objectKey: 'private/video-1/original' },
      published_at: null,
      created_at: new Date('2026-11-30T12:00:00.000Z'),
    });
    repository = {
      find: jest.fn().mockResolvedValue([outbox]),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    queue = {
      add: jest.fn().mockResolvedValue({ id: 'video-job-1' }),
      getJob: jest.fn().mockResolvedValue(null),
    };
    const dataSource = {
      getRepository: jest.fn().mockReturnValue(repository),
    } as unknown as DataSource;
    moduleRef = await Test.createTestingModule({
      providers: [
        VideoProcessingPublisher,
        { provide: DataSource, useValue: dataSource },
        { provide: getQueueToken(VIDEO_PROCESSING_QUEUE), useValue: queue },
      ],
    }).compile();
    publisher = moduleRef.get(VideoProcessingPublisher);
  });

  afterEach(async () => moduleRef.close());

  it('should mark outbox published only after BullMQ accepts the job', async () => {
    await expect(publisher.publishPending()).resolves.toBe(1);
    expect(queue.add).toHaveBeenCalledWith(
      'video.processing.requested',
      { videoId: 'video-1', objectKey: 'private/video-1/original' },
      expect.objectContaining({
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
      }),
    );
    expect(repository.update).toHaveBeenCalledWith(
      { id: 'outbox-1', published_at: expect.anything() },
      { published_at: expect.any(Date) },
    );
    expect(queue.add.mock.invocationCallOrder[0]).toBeLessThan(
      repository.update.mock.invocationCallOrder[0],
    );
  });

  it('should leave the outbox unpublished when queue acceptance fails', async () => {
    queue.add.mockRejectedValueOnce(new Error('Redis unavailable'));

    await expect(publisher.publishPending()).resolves.toBe(0);
    expect(repository.update).not.toHaveBeenCalled();
  });

  it('should replace a terminal queue job when an outbox entry is retried', async () => {
    const terminalJob = {
      getState: jest.fn().mockResolvedValue('failed'),
      remove: jest.fn().mockResolvedValue(undefined),
    };
    queue.getJob.mockResolvedValueOnce(terminalJob);

    await expect(publisher.publishPending()).resolves.toBe(1);
    expect(terminalJob.remove).toHaveBeenCalledTimes(1);
    expect(queue.add).toHaveBeenCalledWith(
      'video.processing.requested',
      expect.anything(),
      expect.objectContaining({ jobId: 'video_video-1_outbox-1' }),
    );
    expect(terminalJob.remove.mock.invocationCallOrder[0]).toBeLessThan(
      queue.add.mock.invocationCallOrder[0],
    );
  });

  it('should guard against concurrent reconciliation passes', async () => {
    let finishAdd: (() => void) | undefined;
    queue.add.mockImplementationOnce(() => new Promise((resolve) => {
      finishAdd = () => resolve({ id: 'video-job-1' });
    }));

    const firstPass = publisher.publishPending();
    await Promise.resolve();
    await expect(publisher.publishPending()).resolves.toBe(0);
    finishAdd?.();
    await expect(firstPass).resolves.toBe(1);
    expect(queue.add).toHaveBeenCalledTimes(1);
  });
});
