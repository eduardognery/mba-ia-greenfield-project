import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, IsNull, type EntityManager } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import {
  VIDEO_PROCESSING_REQUESTED,
  VideoProcessingOutbox,
  type VideoProcessingRequestedPayload,
} from './entities/video-processing-outbox.entity';
import { Video } from './entities/video.entity';
import { VideoStatus } from './entities/video-status.enum';
import { InvalidVideoStatusTransitionError } from './errors/invalid-video-status-transition.error';
import { VideoNotFoundException } from './errors/video-not-found.exception';
import { VideoForbiddenException } from './errors/video-forbidden.exception';
import { UploadNotActiveException } from './errors/upload-not-active.exception';
import { UploadIncompleteException } from './errors/upload-incomplete.exception';
import { StorageUnavailableException } from './errors/storage-unavailable.exception';
import { QueueUnavailableException } from './errors/queue-unavailable.exception';
import { VideoNotRetryableException } from './errors/video-not-retryable.exception';
import { InvalidVideoUploadRequestException } from './errors/invalid-video-upload-request.exception';
import {
  MAX_MULTIPART_PARTS,
  MAX_VIDEO_SIZE,
  UPLOAD_URL_EXPIRES_IN_SECONDS,
  VIDEO_PART_SIZE,
  VideoStorageService,
} from './storage/video-storage.service';

const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;

export interface CreateVideoUploadInput {
  fileName: string;
  contentType: string;
  fileSize: number;
}

export interface UploadPartManifestEntry {
  partNumber: number;
  etag: string;
}

const allowedTransitions: ReadonlyMap<
  VideoStatus,
  ReadonlySet<VideoStatus>
> = new Map([
  [VideoStatus.DRAFT, new Set([VideoStatus.UPLOADING])],
  [VideoStatus.UPLOADING, new Set([VideoStatus.UPLOADED])],
  [VideoStatus.UPLOADED, new Set([VideoStatus.QUEUED])],
  [VideoStatus.QUEUED, new Set([VideoStatus.PROCESSING])],
  [VideoStatus.PROCESSING, new Set([VideoStatus.READY, VideoStatus.FAILED])],
  [VideoStatus.FAILED, new Set([VideoStatus.QUEUED])],
  [VideoStatus.READY, new Set()],
]);

@Injectable()
export class VideosService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly storage: VideoStorageService,
  ) {}

  async createUpload(ownerId: string, input: CreateVideoUploadInput) {
    if (
      !Number.isSafeInteger(input.fileSize) ||
      input.fileSize < 1 ||
      input.fileSize > MAX_VIDEO_SIZE
    ) {
      throw new InvalidVideoUploadRequestException(
        'fileSize must be between 1 byte and 10GB',
      );
    }
    if (!input.contentType || !input.fileName) {
      throw new InvalidVideoUploadRequestException(
        'fileName and contentType are required',
      );
    }
    if (
      input.fileName.length > 255 ||
      !/^video\/(mp4|webm|quicktime|x-matroska|mpeg|ogg)$/i.test(
        input.contentType,
      )
    ) {
      throw new InvalidVideoUploadRequestException(
        'fileName or contentType is not supported',
      );
    }

    const partCount = Math.ceil(input.fileSize / VIDEO_PART_SIZE);
    if (partCount > MAX_MULTIPART_PARTS)
      throw new InvalidVideoUploadRequestException('Too many multipart parts');
    const objectKey = `private/${randomUUID()}/original`;
    const channel = await this.dataSource
      .getRepository(Channel)
      .findOneBy({ user_id: ownerId });
    if (!channel) throw new VideoForbiddenException();
    const video = await this.dataSource.getRepository(Video).save(
      this.dataSource.getRepository(Video).create({
        channel_id: channel.id,
        status: VideoStatus.DRAFT,
        original_object_key: objectKey,
        file_size: String(input.fileSize),
      }),
    );

    let uploadId: string | undefined;
    try {
      try {
        uploadId = await this.storage.initiate(objectKey, input.contentType);
      } catch {
        throw new StorageUnavailableException();
      }
      await this.dataSource.getRepository(Video).update(video.id, {
        multipart_upload_id: uploadId,
        status: VideoStatus.UPLOADING,
      });
      return {
        id: video.id,
        status: VideoStatus.UPLOADING,
        uploadId,
        partSize: VIDEO_PART_SIZE,
        partCount,
        expiresAt: new Date(video.created_at.getTime() + UPLOAD_TTL_MS),
      };
    } catch (error) {
      if (uploadId)
        await this.storage.abort(objectKey, uploadId).catch(() => undefined);
      await this.dataSource.getRepository(Video).delete(video.id);
      throw error;
    }
  }

  async signUploadParts(
    ownerId: string,
    videoId: string,
    partNumbers: number[],
  ): Promise<{
    parts: { partNumber: number; uploadUrl: string; expiresAt: Date }[];
  }> {
    const video = await this.dataSource
      .getRepository(Video)
      .findOneBy({ id: videoId });
    if (!video) throw new VideoNotFoundException();
    await this.assertChannelOwnership(video.channel_id, ownerId);
    if (video.status !== VideoStatus.UPLOADING || !video.multipart_upload_id) {
      throw new UploadNotActiveException();
    }
    const count = Math.ceil(Number(video.file_size) / VIDEO_PART_SIZE);
    if (
      !partNumbers.length ||
      new Set(partNumbers).size !== partNumbers.length ||
      partNumbers.some(
        (part) => !Number.isInteger(part) || part < 1 || part > count,
      )
    ) {
      throw new InvalidVideoUploadRequestException(
        'Invalid or duplicate part number',
      );
    }
    const expiresAt = new Date(
      Date.now() + UPLOAD_URL_EXPIRES_IN_SECONDS * 1000,
    );
    try {
      return {
        parts: await Promise.all(
          partNumbers.map(async (partNumber) => ({
            partNumber,
            uploadUrl: await this.storage.signPart(
              video.original_object_key,
              video.multipart_upload_id!,
              partNumber,
            ),
            expiresAt,
          })),
        ),
      };
    } catch {
      throw new StorageUnavailableException();
    }
  }

  async completeUpload(
    ownerId: string,
    videoId: string,
    manifest: UploadPartManifestEntry[],
  ): Promise<Video> {
    const video = await this.dataSource
      .getRepository(Video)
      .findOneBy({ id: videoId });
    if (!video) throw new VideoNotFoundException();
    await this.assertChannelOwnership(video.channel_id, ownerId);
    if (video.status === VideoStatus.QUEUED) return video;
    if (video.status !== VideoStatus.UPLOADING || !video.multipart_upload_id) {
      throw new UploadNotActiveException();
    }
    if (
      !manifest.length ||
      new Set(manifest.map(({ partNumber }) => partNumber)).size !==
        manifest.length ||
      manifest.some(
        ({ partNumber, etag }) =>
          !Number.isInteger(partNumber) || partNumber < 1 || !etag.trim(),
      )
    ) {
      throw new UploadIncompleteException();
    }
    const expectedCount = Math.ceil(Number(video.file_size) / VIDEO_PART_SIZE);
    if (
      manifest.length !== expectedCount ||
      [...manifest]
        .sort((a, b) => a.partNumber - b.partNumber)
        .some((part, index) => part.partNumber !== index + 1)
    ) {
      throw new UploadIncompleteException();
    }
    const parts = [...manifest]
      .sort((a, b) => a.partNumber - b.partNumber)
      .map(({ partNumber, etag }) => ({ PartNumber: partNumber, ETag: etag }));

    try {
      await this.storage.completeIdempotently(
        video.original_object_key,
        video.multipart_upload_id,
        parts,
      );
    } catch (error) {
      const name = (error as { name?: string }).name;
      if (
        [
          'InvalidPart',
          'InvalidPartOrder',
          'NoSuchUpload',
          'EntityTooSmall',
          'InvalidRequest',
        ].includes(name || '')
      ) {
        throw new UploadIncompleteException();
      }
      throw new StorageUnavailableException();
    }
    try {
      return await this.dataSource.transaction(async (manager) => {
        const repository = manager.getRepository(Video);
        const lockedVideo = await repository.findOne({
          where: { id: videoId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!lockedVideo) throw new VideoNotFoundException();
        if (lockedVideo.status === VideoStatus.QUEUED) return lockedVideo;
        if (lockedVideo.status !== VideoStatus.UPLOADING) {
          throw new UploadNotActiveException();
        }
        lockedVideo.status = VideoStatus.UPLOADED;
        await repository.save(lockedVideo);
        lockedVideo.status = VideoStatus.QUEUED;
        const savedVideo = await repository.save(lockedVideo);
        await this.createOrResetProcessingOutbox(manager, savedVideo);
        return savedVideo;
      });
    } catch (error) {
      if (
        error instanceof VideoNotFoundException ||
        error instanceof InvalidVideoStatusTransitionError ||
        error instanceof UploadNotActiveException ||
        error instanceof QueueUnavailableException
      )
        throw error;
      throw new QueueUnavailableException();
    }
  }

  async retryProcessing(ownerId: string, videoId: string): Promise<Video> {
    const videos = this.dataSource.getRepository(Video);
    const existing = await videos.findOneBy({ id: videoId });
    if (!existing) throw new VideoNotFoundException();
    await this.assertChannelOwnership(existing.channel_id, ownerId);
    if (existing.status !== VideoStatus.FAILED)
      throw new VideoNotRetryableException();
    let sourceExists: boolean;
    try {
      sourceExists = await this.storage.objectExists(
        existing.original_object_key,
      );
    } catch {
      throw new StorageUnavailableException();
    }
    if (!sourceExists) throw new VideoNotRetryableException();

    try {
      return await this.dataSource.transaction(async (manager) => {
        const repository = manager.getRepository(Video);
        const video = await repository.findOne({
          where: { id: videoId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!video) throw new VideoNotFoundException();
        await this.assertChannelOwnership(video.channel_id, ownerId, manager);
        if (video.status !== VideoStatus.FAILED)
          throw new VideoNotRetryableException();
        video.status = VideoStatus.QUEUED;
        video.failure_reason = null;
        const saved = await repository.save(video);
        await this.createOrResetProcessingOutbox(manager, saved);
        return saved;
      });
    } catch (error) {
      if (
        error instanceof VideoNotFoundException ||
        error instanceof VideoForbiddenException ||
        error instanceof VideoNotRetryableException
      )
        throw error;
      throw new QueueUnavailableException();
    }
  }

  async cancelUpload(ownerId: string, videoId: string): Promise<void> {
    await this.abortAndRemoveUpload(videoId, ownerId);
  }

  async cleanupExpiredUploads(now = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - UPLOAD_TTL_MS);
    const expired = await this.dataSource.getRepository(Video).find({
      where: { status: VideoStatus.UPLOADING },
    });
    let removed = 0;
    for (const video of expired.filter((item) => item.created_at < cutoff)) {
      await this.abortAndRemoveUpload(video.id);
      removed++;
    }
    return removed;
  }

  private async abortAndRemoveUpload(
    videoId: string,
    ownerId?: string,
  ): Promise<void> {
    const video = await this.dataSource
      .getRepository(Video)
      .findOneBy({ id: videoId });
    if (!video) throw new VideoNotFoundException();
    if (ownerId) await this.assertChannelOwnership(video.channel_id, ownerId);
    if (video.status !== VideoStatus.UPLOADING)
      throw new UploadNotActiveException();
    if (video.multipart_upload_id) {
      await this.storage.abort(
        video.original_object_key,
        video.multipart_upload_id,
      );
    }
    await this.dataSource.getRepository(Video).delete(video.id);
  }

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
      if (nextStatus === VideoStatus.QUEUED) video.failure_reason = null;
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

  private async assertChannelOwnership(
    channelId: string,
    userId: string,
    manager = this.dataSource.manager,
  ): Promise<void> {
    const channel = await manager
      .getRepository(Channel)
      .findOneBy({ id: channelId, user_id: userId });
    if (!channel) throw new VideoForbiddenException();
  }
}
