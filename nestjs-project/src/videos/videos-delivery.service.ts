import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Video } from './entities/video.entity';
import { VideoStatus } from './entities/video-status.enum';
import { VideoNotFoundException } from './errors/video-not-found.exception';
import {
  VideoDeliveryService,
  type SignedVideoDelivery,
} from './storage/video-delivery.service';

@Injectable()
export class VideosDeliveryService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly delivery: VideoDeliveryService,
  ) {}

  async createPlaybackUrl(videoId: string): Promise<SignedVideoDelivery> {
    const video = await this.findReadyVideo(videoId);
    return this.delivery.signPlayback(video.original_object_key);
  }

  async createDownloadUrl(videoId: string): Promise<SignedVideoDelivery> {
    const video = await this.findReadyVideo(videoId);
    return this.delivery.signDownload(video.original_object_key, video.id);
  }

  private async findReadyVideo(videoId: string): Promise<Video> {
    const video = await this.dataSource.getRepository(Video).findOneBy({
      id: videoId,
      status: VideoStatus.READY,
    });
    if (!video) throw new VideoNotFoundException();
    return video;
  }
}
