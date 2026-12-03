import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Inject, Injectable } from '@nestjs/common';
import { type ConfigType } from '@nestjs/config';
import storageConfig from '../../config/storage.config';
import { PRESIGNED_S3_CLIENT } from './s3-client.tokens';
import { StorageUnavailableException } from '../errors/storage-unavailable.exception';

export const VIDEO_DELIVERY_URL_TTL_SECONDS = 300;

export interface SignedVideoDelivery {
  url: string;
  expiresAt: Date;
  acceptRanges: 'bytes';
}

@Injectable()
export class VideoDeliveryService {
  constructor(
    @Inject(PRESIGNED_S3_CLIENT)
    private readonly presignedS3: S3Client,
    @Inject(storageConfig.KEY)
    private readonly config: ConfigType<typeof storageConfig>,
  ) {}

  signPlayback(objectKey: string): Promise<SignedVideoDelivery> {
    return this.sign(objectKey);
  }

  signDownload(
    objectKey: string,
    videoId: string,
  ): Promise<SignedVideoDelivery> {
    return this.sign(objectKey, `attachment; filename="video-${videoId}"`);
  }

  private async sign(
    objectKey: string,
    contentDisposition?: string,
  ): Promise<SignedVideoDelivery> {
    const expiresAt = new Date(
      Date.now() + VIDEO_DELIVERY_URL_TTL_SECONDS * 1000,
    );
    try {
      const url = await getSignedUrl(
        this.presignedS3,
        new GetObjectCommand({
          Bucket: this.config.bucket,
          Key: objectKey,
          ...(contentDisposition && {
            ResponseContentDisposition: contentDisposition,
          }),
        }),
        { expiresIn: VIDEO_DELIVERY_URL_TTL_SECONDS },
      );
      return { url, expiresAt, acceptRanges: 'bytes' };
    } catch {
      throw new StorageUnavailableException();
    }
  }
}
