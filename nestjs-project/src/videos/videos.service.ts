import { Injectable } from '@nestjs/common';
import { DataSource, IsNull, type EntityManager } from 'typeorm';
import {
  VIDEO_PROCESSING_REQUESTED,
  VideoProcessingOutbox,
  type VideoProcessingRequestedPayload,
} from './entities/video-processing-outbox.entity';
import { Video } from './entities/video.entity';
import { VideoStatus } from './entities/video-status.enum';
import { InvalidVideoStatusTransitionError } from './errors/invalid-video-status-transition.error';
import { VideoNotFoundException } from './errors/video-not-found.exception';

const allowedTransitions: ReadonlyMap<VideoStatus, ReadonlySet<VideoStatus>> =
  new Map([
    [VideoStatus.DRAFT, new Set([VideoStatus.UPLOADING])],
    [VideoStatus.UPLOADING, new Set([VideoStatus.UPLOADED])],
    [VideoStatus.UPLOADED, new Set([VideoStatus.QUEUED])],
    [
      VideoStatus.QUEUED,
      new Set([VideoStatus.PROCESSING]),
    ],
    [
      VideoStatus.PROCESSING,
      new Set([VideoStatus.READY, VideoStatus.FAILED]),
    ],
    [VideoStatus.FAILED, new Set([VideoStatus.QUEUED])],
    [VideoStatus.READY, new Set()],
  ]);

@Injectable()
export class VideosService {
  constructor(private readonly dataSource: DataSource) {}

  async transitionStatus(
    videoId: string,
    nextStatus: VideoStatus,
  ): Promise<Video> {
    return this.dataSource.transaction(async (manager) => {
      const videoRepository = manager.getRepository(Video);
      const video = await videoRepository.findOne({
        where: { id: videoId },
        lock: { mode: 'pessimistic_write' },
      });

      if (!video) {
        throw new VideoNotFoundException();
      }

      if (!allowedTransitions.get(video.status)?.has(nextStatus)) {
        throw new InvalidVideoStatusTransitionError(video.status, nextStatus);
      }

      video.status = nextStatus;
      const savedVideo = await videoRepository.save(video);

      if (nextStatus === VideoStatus.QUEUED) {
        await this.createOrResetProcessingOutbox(manager, savedVideo);
      }

      return savedVideo;
    });
  }

  findUnpublishedProcessingRequests(): Promise<VideoProcessingOutbox[]> {
    return this.dataSource.getRepository(VideoProcessingOutbox).find({
      where: { published_at: IsNull() },
      order: { created_at: 'ASC' },
    });
  }

  private async createOrResetProcessingOutbox(
    manager: EntityManager,
    video: Video,
  ): Promise<void> {
    const repository = manager.getRepository(VideoProcessingOutbox);
    const payload: VideoProcessingRequestedPayload = {
      videoId: video.id,
      objectKey: video.original_object_key,
    };
    const existingOutbox = await repository.findOneBy({ video_id: video.id });

    if (existingOutbox) {
      existingOutbox.event_type = VIDEO_PROCESSING_REQUESTED;
      existingOutbox.payload = payload;
      existingOutbox.published_at = null;
      await repository.save(existingOutbox);
      return;
    }

    await repository.save(
      repository.create({
        video_id: video.id,
        event_type: VIDEO_PROCESSING_REQUESTED,
        payload,
        published_at: null,
      }),
    );
  }
}
