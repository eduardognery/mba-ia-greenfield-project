import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import type { Job, Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import workerConfig, {
  VIDEO_PROCESSING_BACKOFF_MS,
  VIDEO_PROCESSING_MAX_ATTEMPTS,
} from '../config/worker.config';
import {
  SAFE_PROCESSING_FAILURE_REASON,
  VIDEO_PROCESSING_COMPLETED,
  VIDEO_PROCESSING_EVENTS_QUEUE,
  VIDEO_PROCESSING_FAILED,
  VIDEO_PROCESSING_QUEUE,
  VIDEO_PROCESSING_REQUESTED,
  type VideoProcessingCompletedEvent,
  type VideoProcessingFailedEvent,
  type VideoProcessingJob,
} from '../videos/processing/video-processing.events';
import { VideoProcessorService } from '../videos/processing/video-processor.service';
import { VideoProcessingStateService } from '../videos/processing/video-processing-state.service';

const workerSettings = workerConfig();

@Processor(VIDEO_PROCESSING_QUEUE, {
  concurrency: workerSettings.concurrency,
  lockDuration: workerSettings.lockDurationMs,
})
export class VideoProcessingProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessingProcessor.name);

  constructor(
    private readonly videoProcessor: VideoProcessorService,
    @InjectQueue(VIDEO_PROCESSING_EVENTS_QUEUE)
    private readonly eventQueue: Queue<
      VideoProcessingCompletedEvent | VideoProcessingFailedEvent
    >,
    @Inject(workerConfig.KEY)
    private readonly config: ConfigType<typeof workerConfig>,
  ) {
    super();
  }

  async process(job: Job<VideoProcessingJob>): Promise<void> {
    if (job.name !== VIDEO_PROCESSING_REQUESTED) {
      this.logger.warn('Ignoring an unknown video processing job');
      return;
    }

    const attempt = job.attemptsMade + 1;
    try {
      const completed = await this.videoProcessor.process(job.data.videoId);
      if (!completed) return;
      await this.eventQueue.add(VIDEO_PROCESSING_COMPLETED, completed, {
        jobId: `video_completed_${completed.videoId}_${randomUUID()}`,
        attempts: VIDEO_PROCESSING_MAX_ATTEMPTS,
        backoff: { type: 'exponential', delay: VIDEO_PROCESSING_BACKOFF_MS },
        removeOnComplete: true,
        removeOnFail: false,
      });
    } catch (error) {
      if (attempt >= Number(job.opts.attempts || this.config.maxAttempts)) {
        const failed: VideoProcessingFailedEvent = {
          videoId: job.data.videoId,
          attempt,
          failureReason: SAFE_PROCESSING_FAILURE_REASON,
        };
        await this.eventQueue.add(VIDEO_PROCESSING_FAILED, failed, {
          jobId: `video_failed_${failed.videoId}_${randomUUID()}`,
          attempts: VIDEO_PROCESSING_MAX_ATTEMPTS,
          backoff: { type: 'exponential', delay: VIDEO_PROCESSING_BACKOFF_MS },
          removeOnComplete: true,
          removeOnFail: false,
        });
      }
      throw error;
    }
  }
}

@Processor(VIDEO_PROCESSING_EVENTS_QUEUE, {
  concurrency: 1,
  lockDuration: workerSettings.lockDurationMs,
})
export class VideoProcessingEventsProcessor extends WorkerHost {
  constructor(
    private readonly state: VideoProcessingStateService,
    @Inject(workerConfig.KEY)
    private readonly config: ConfigType<typeof workerConfig>,
  ) {
    super();
  }

  async process(
    job: Job<VideoProcessingCompletedEvent | VideoProcessingFailedEvent>,
  ): Promise<void> {
    if (job.name === VIDEO_PROCESSING_COMPLETED) {
      await this.state.consumeCompleted(
        job.data as VideoProcessingCompletedEvent,
      );
      return;
    }
    if (job.name === VIDEO_PROCESSING_FAILED) {
      await this.state.consumeFailed(
        job.data as VideoProcessingFailedEvent,
        this.config.maxAttempts,
      );
    }
  }
}
