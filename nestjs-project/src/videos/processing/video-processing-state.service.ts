import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { VideoProcessingOutbox } from '../entities/video-processing-outbox.entity';
import { Video } from '../entities/video.entity';
import { VideoStatus } from '../entities/video-status.enum';
import {
  SAFE_PROCESSING_FAILURE_REASON,
  type VideoProcessingCompletedEvent,
  type VideoProcessingFailedEvent,
} from './video-processing.events';

@Injectable()
export class VideoProcessingStateService {
  constructor(private readonly dataSource: DataSource) {}

  async beginProcessing(videoId: string): Promise<Video | null> {
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(Video);
      const video = await repository.findOne({
        where: { id: videoId },
        lock: { mode: 'pessimistic_write' },
      });
      if (
        !video ||
        [VideoStatus.READY, VideoStatus.FAILED].includes(video.status)
      ) {
        return null;
      }
      if (
        video.status !== VideoStatus.QUEUED &&
        video.status !== VideoStatus.PROCESSING
      ) {
        return null;
      }
      video.status = VideoStatus.PROCESSING;
      video.processing_attempts += 1;
      return repository.save(video);
    });
  }

  async consumeCompleted(event: VideoProcessingCompletedEvent): Promise<void> {
    if (
      !Number.isFinite(event.durationSeconds) ||
      event.durationSeconds <= 0 ||
      !Number.isInteger(event.width) ||
      event.width < 1 ||
      !Number.isInteger(event.height) ||
      event.height < 1 ||
      !event.format.trim() ||
      !event.thumbnailObjectKey.trim()
    ) {
      throw new Error('Video processing completion event is invalid');
    }

    await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(Video);
      const video = await repository.findOne({
        where: { id: event.videoId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!video || video.status === VideoStatus.READY) return;
      if (video.status !== VideoStatus.PROCESSING) return;
      if (video.original_object_key !== event.objectKey) {
        throw new Error(
          'Video processing completion object does not match the video',
        );
      }

      video.duration_seconds = String(event.durationSeconds);
      video.width = event.width;
      video.height = event.height;
      video.format = event.format;
      video.thumbnail_object_key = event.thumbnailObjectKey;
      video.failure_reason = null;
      video.status = VideoStatus.READY;
      await repository.save(video);
    });
  }

  async consumeFailed(
    event: VideoProcessingFailedEvent,
    maxAttempts: number,
  ): Promise<void> {
    if (event.attempt < maxAttempts) return;
    await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(Video);
      const video = await repository.findOne({
        where: { id: event.videoId },
        lock: { mode: 'pessimistic_write' },
      });
      if (
        !video ||
        [VideoStatus.READY, VideoStatus.FAILED].includes(video.status)
      ) {
        return;
      }
      if (
        video.status !== VideoStatus.PROCESSING &&
        video.status !== VideoStatus.QUEUED
      ) {
        return;
      }
      video.status = VideoStatus.FAILED;
      video.failure_reason = SAFE_PROCESSING_FAILURE_REASON;
      await repository.save(video);

      const outboxRepository = manager.getRepository(VideoProcessingOutbox);
      const outbox = await outboxRepository.findOneBy({ video_id: video.id });
      if (outbox && outbox.published_at === null) {
        outbox.published_at = new Date();
        await outboxRepository.save(outbox);
      }
    });
  }
}
