import { getQueueToken } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Job } from 'bullmq';
import workerConfig from '../config/worker.config';
import { VideoProcessorService } from '../videos/processing/video-processor.service';
import {
  SAFE_PROCESSING_FAILURE_REASON,
  VIDEO_PROCESSING_COMPLETED,
  VIDEO_PROCESSING_EVENTS_QUEUE,
  VIDEO_PROCESSING_FAILED,
  VIDEO_PROCESSING_QUEUE,
  VIDEO_PROCESSING_REQUESTED,
  type VideoProcessingCompletedEvent,
  type VideoProcessingJob,
} from '../videos/processing/video-processing.events';
import { VideoProcessingProcessor } from './video-processing.processor';

describe('VideoProcessingProcessor', () => {
  let moduleRef: TestingModule;
  let processor: VideoProcessingProcessor;
  let processing: { process: jest.Mock };
  let events: { add: jest.Mock };

  beforeEach(async () => {
    processing = { process: jest.fn() };
    events = { add: jest.fn().mockResolvedValue({ id: 'event-job' }) };
    moduleRef = await Test.createTestingModule({
      providers: [
        VideoProcessingProcessor,
        { provide: VideoProcessorService, useValue: processing },
        {
          provide: getQueueToken(VIDEO_PROCESSING_EVENTS_QUEUE),
          useValue: events,
        },
        {
          provide: workerConfig.KEY,
          useValue: { maxAttempts: 3, backoffDelayMs: 1000 },
        },
        {
          provide: getQueueToken(VIDEO_PROCESSING_QUEUE),
          useValue: { add: jest.fn() },
        },
      ],
    }).compile();
    processor = moduleRef.get(VideoProcessingProcessor);
  });

  afterEach(async () => moduleRef.close());

  it('should emit a durable completed event after media processing succeeds', async () => {
    const completed: VideoProcessingCompletedEvent = {
      videoId: 'video-1',
      objectKey: 'private/video-1/original',
      durationSeconds: 1,
      width: 160,
      height: 120,
      format: 'mp4',
      thumbnailObjectKey: 'private/video-1/thumbnail.jpg',
    };
    processing.process.mockResolvedValue(completed);
    const job = {
      name: VIDEO_PROCESSING_REQUESTED,
      data: { videoId: 'video-1', objectKey: completed.objectKey },
      attemptsMade: 0,
      opts: { attempts: 3 },
    } as Job<VideoProcessingJob>;

    await processor.process(job);

    expect(events.add).toHaveBeenCalledWith(
      VIDEO_PROCESSING_COMPLETED,
      completed,
      expect.objectContaining({
        attempts: 3,
      }),
    );
    const emitted = events.add.mock.calls[0] as unknown as [
      string,
      unknown,
      { jobId: string; attempts: number },
    ];
    expect(emitted[2].jobId).toMatch(/^video_completed_video-1_/);
  });

  it('should emit only a safe failed event after the final processing attempt', async () => {
    processing.process.mockRejectedValue(
      new Error('secret object-store details'),
    );
    const job = {
      name: VIDEO_PROCESSING_REQUESTED,
      data: { videoId: 'video-1', objectKey: 'private/video-1/original' },
      attemptsMade: 2,
      opts: { attempts: 3 },
    } as Job<VideoProcessingJob>;

    await expect(processor.process(job)).rejects.toThrow(
      'secret object-store details',
    );
    expect(events.add).toHaveBeenCalledWith(
      VIDEO_PROCESSING_FAILED,
      {
        videoId: 'video-1',
        attempt: 3,
        failureReason: SAFE_PROCESSING_FAILURE_REASON,
      },
      expect.objectContaining({
        attempts: 3,
      }),
    );
    const emitted = events.add.mock.calls[0] as unknown as [
      string,
      unknown,
      { jobId: string; attempts: number },
    ];
    expect(emitted[2].jobId).toMatch(/^video_failed_video-1_/);
  });

  it('should not emit a terminal failure while BullMQ can still retry', async () => {
    processing.process.mockRejectedValue(new Error('retry me'));
    const job = {
      name: VIDEO_PROCESSING_REQUESTED,
      data: { videoId: 'video-1', objectKey: 'private/video-1/original' },
      attemptsMade: 0,
      opts: { attempts: 3 },
    } as Job<VideoProcessingJob>;

    await expect(processor.process(job)).rejects.toThrow('retry me');
    expect(events.add).not.toHaveBeenCalled();
  });
});
