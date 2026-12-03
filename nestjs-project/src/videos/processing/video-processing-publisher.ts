import { InjectQueue } from '@nestjs/bullmq';
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import type { Queue } from 'bullmq';
import { DataSource, IsNull } from 'typeorm';
import {
  VIDEO_PROCESSING_BACKOFF_MS,
  VIDEO_PROCESSING_MAX_ATTEMPTS,
} from '../../config/worker.config';
import { VIDEO_PROCESSING_REQUESTED } from '../entities/video-processing-outbox.entity';
import { VideoProcessingOutbox } from '../entities/video-processing-outbox.entity';
import { VIDEO_PROCESSING_QUEUE } from './video-processing.events';
import type { VideoProcessingJob } from './video-processing.events';

const RECONCILIATION_INTERVAL_MS = 5_000;

@Injectable()
export class VideoProcessingPublisher implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(VideoProcessingPublisher.name);
  private interval?: NodeJS.Timeout;
  private isPublishing = false;

  constructor(
    private readonly dataSource: DataSource,
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly queue: Queue<VideoProcessingJob>,
  ) {}

  onModuleInit(): void {
    this.interval = setInterval(() => {
      void this.publishPending().catch(() => {
        this.logger.warn('Video processing outbox reconciliation will retry');
      });
    }, RECONCILIATION_INTERVAL_MS);
    this.interval.unref();
    void this.publishPending().catch(() => {
      this.logger.warn('Video processing outbox reconciliation will retry');
    });
  }

  onModuleDestroy(): void {
    if (this.interval) clearInterval(this.interval);
  }

  async publishPending(): Promise<number> {
    if (this.isPublishing) return 0;
    this.isPublishing = true;
    let published = 0;
    try {
      const repository = this.dataSource.getRepository(VideoProcessingOutbox);
      const pending = await repository.find({
        where: { published_at: IsNull() },
        order: { created_at: 'ASC' },
      });
      for (const outbox of pending) {
        try {
          const jobId = `video_${outbox.video_id}_${outbox.id}`;
          const existingJob = await this.queue.getJob(jobId);
          if (existingJob) {
            const state = await existingJob.getState();
            if (state === 'failed' || state === 'completed') {
              await existingJob.remove();
            }
          }
          await this.queue.add(VIDEO_PROCESSING_REQUESTED, outbox.payload, {
            jobId,
            attempts: VIDEO_PROCESSING_MAX_ATTEMPTS,
            backoff: {
              type: 'exponential',
              delay: VIDEO_PROCESSING_BACKOFF_MS,
            },
            removeOnComplete: true,
            removeOnFail: false,
          });
          const result = await repository.update(
            { id: outbox.id, published_at: IsNull() },
            { published_at: new Date() },
          );
          if (result.affected) published += 1;
        } catch {
          this.logger.warn(
            'Video processing publication is pending reconciliation',
          );
        }
      }
      return published;
    } catch {
      this.logger.warn('Video processing outbox reconciliation will retry');
      return published;
    } finally {
      this.isPublishing = false;
    }
  }
}
