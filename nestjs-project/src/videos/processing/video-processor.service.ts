import { Inject, Injectable } from '@nestjs/common';
import { type ConfigType } from '@nestjs/config';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import workerConfig from '../../config/worker.config';
import { VideoStorageService } from '../storage/video-storage.service';
import { VideoProcessingStateService } from './video-processing-state.service';
import { type VideoProcessingCompletedEvent } from './video-processing.events';

const execFileAsync = promisify(execFile);

interface ProbeStream {
  codec_type?: string;
  width?: number;
  height?: number;
  duration?: string;
}

interface ProbeResult {
  format?: {
    duration?: string;
    format_name?: string;
  };
  streams?: ProbeStream[];
}

@Injectable()
export class VideoProcessorService {
  constructor(
    private readonly storage: VideoStorageService,
    private readonly processingState: VideoProcessingStateService,
    @Inject(workerConfig.KEY)
    private readonly config: ConfigType<typeof workerConfig>,
  ) {}

  async process(
    videoId: string,
  ): Promise<VideoProcessingCompletedEvent | null> {
    const video = await this.processingState.beginProcessing(videoId);
    if (!video) return null;

    const directory = await mkdtemp(join(tmpdir(), 'streamtube-video-'));
    const sourcePath = join(directory, 'source');
    const thumbnailPath = join(directory, 'thumbnail.jpg');
    try {
      await this.storage.downloadObjectToFile(
        video.original_object_key,
        sourcePath,
      );
      const metadata = await this.probe(sourcePath);
      const thumbnailObjectKey = `private/${video.id}/thumbnail.jpg`;
      await this.createThumbnail(
        sourcePath,
        thumbnailPath,
        metadata.durationSeconds,
      );
      await this.storage.uploadFileAsObject(
        thumbnailObjectKey,
        thumbnailPath,
        'image/jpeg',
      );

      const completed: VideoProcessingCompletedEvent = {
        videoId: video.id,
        objectKey: video.original_object_key,
        durationSeconds: metadata.durationSeconds,
        width: metadata.width,
        height: metadata.height,
        format: metadata.format,
        thumbnailObjectKey,
      };
      return completed;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  private async probe(sourcePath: string): Promise<{
    durationSeconds: number;
    width: number;
    height: number;
    format: string;
  }> {
    const { stdout } = await execFileAsync(
      this.config.ffprobePath,
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'format=duration,format_name:stream=codec_type,width,height,duration',
        '-of',
        'json',
        sourcePath,
      ],
      { timeout: this.config.processingTimeoutMs, maxBuffer: 2 * 1024 * 1024 },
    );
    const result = JSON.parse(stdout) as ProbeResult;
    const stream = result.streams?.find((item) => item.codec_type === 'video');
    const durationSeconds = Number(result.format?.duration ?? stream?.duration);
    const width = Number(stream?.width);
    const height = Number(stream?.height);
    const format = result.format?.format_name?.split(',')[0]?.trim();
    if (
      !Number.isFinite(durationSeconds) ||
      durationSeconds <= 0 ||
      !Number.isInteger(width) ||
      width < 1 ||
      !Number.isInteger(height) ||
      height < 1 ||
      !format
    ) {
      throw new Error('Video metadata could not be extracted');
    }
    return { durationSeconds, width, height, format };
  }

  private async createThumbnail(
    sourcePath: string,
    outputPath: string,
    durationSeconds: number,
  ): Promise<void> {
    const timestamp = Math.min(durationSeconds / 2, 5).toFixed(3);
    await execFileAsync(
      this.config.ffmpegPath,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-ss',
        timestamp,
        '-i',
        sourcePath,
        '-frames:v',
        '1',
        '-vf',
        'scale=640:-2',
        '-q:v',
        '2',
        outputPath,
      ],
      { timeout: this.config.processingTimeoutMs, maxBuffer: 2 * 1024 * 1024 },
    );
  }
}
