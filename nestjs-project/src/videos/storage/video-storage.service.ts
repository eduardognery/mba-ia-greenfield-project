import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
  type CompletedPart,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Inject, Injectable } from '@nestjs/common';
import { type ConfigType } from '@nestjs/config';
import { createReadStream, createWriteStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import storageConfig from '../../config/storage.config';
import { PRESIGNED_S3_CLIENT } from './s3-client.tokens';

export const MAX_VIDEO_SIZE = 10 * 1024 * 1024 * 1024;
export const VIDEO_PART_SIZE = 64 * 1024 * 1024;
export const VIDEO_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;
export const PART_URL_TTL_SECONDS = 5 * 60;
export const UPLOAD_URL_EXPIRES_IN_SECONDS = PART_URL_TTL_SECONDS;
export const MAX_MULTIPART_PARTS = 10_000;

export interface CompletedVideoPart {
  partNumber: number;
  etag: string;
}

@Injectable()
export class VideoStorageService {
  constructor(
    private readonly s3: S3Client,
    @Inject(PRESIGNED_S3_CLIENT)
    private readonly presignedS3: S3Client,
    @Inject(storageConfig.KEY)
    private readonly config: ConfigType<typeof storageConfig>,
  ) {}

  async initiate(key: string, contentType: string): Promise<string> {
    const result = await this.s3.send(
      new CreateMultipartUploadCommand({
        Bucket: this.config.bucket,
        Key: key,
        ContentType: contentType,
      }),
    );
    if (!result.UploadId)
      throw new Error('Storage did not return an upload ID');
    return result.UploadId;
  }

  signPart(key: string, uploadId: string, partNumber: number): Promise<string> {
    if (
      !Number.isInteger(partNumber) ||
      partNumber < 1 ||
      partNumber > MAX_MULTIPART_PARTS
    ) {
      throw new RangeError('partNumber is outside the supported range');
    }
    return getSignedUrl(
      this.presignedS3,
      new UploadPartCommand({
        Bucket: this.config.bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
      }),
      { expiresIn: UPLOAD_URL_EXPIRES_IN_SECONDS },
    );
  }

  async completeIdempotently(
    key: string,
    uploadId: string,
    parts: CompletedPart[],
  ): Promise<void> {
    const sortedParts = [...parts].sort(
      (left, right) => (left.PartNumber ?? 0) - (right.PartNumber ?? 0),
    );
    try {
      await this.s3.send(
        new CompleteMultipartUploadCommand({
          Bucket: this.config.bucket,
          Key: key,
          UploadId: uploadId,
          MultipartUpload: { Parts: sortedParts },
        }),
      );
    } catch (error) {
      // A successful completion followed by a DB failure leaves no multipart upload to retry.
      // Confirm the object exists before treating the repeated completion as successful.
      try {
        await this.s3.send(
          new HeadObjectCommand({ Bucket: this.config.bucket, Key: key }),
        );
      } catch {
        throw error;
      }
    }
  }

  async abort(key: string, uploadId: string): Promise<void> {
    try {
      await this.s3.send(
        new AbortMultipartUploadCommand({
          Bucket: this.config.bucket,
          Key: key,
          UploadId: uploadId,
        }),
      );
    } catch (error) {
      if ((error as { name?: string }).name !== 'NoSuchUpload') throw error;
    }
  }

  async objectExists(key: string): Promise<boolean> {
    try {
      await this.s3.send(
        new HeadObjectCommand({ Bucket: this.config.bucket, Key: key }),
      );
      return true;
    } catch (error) {
      if (
        ['NotFound', 'NoSuchKey', '404'].includes(
          (error as { name?: string }).name || '',
        )
      ) {
        return false;
      }
      throw error;
    }
  }

  async downloadObjectToFile(
    key: string,
    destinationPath: string,
  ): Promise<void> {
    const response = await this.s3.send(
      new GetObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
      }),
    );
    if (!response.Body)
      throw new Error('Storage returned an empty object body');
    await pipeline(
      response.Body as NodeJS.ReadableStream,
      createWriteStream(destinationPath, { flags: 'w' }),
    );
  }

  async uploadFileAsObject(
    key: string,
    sourcePath: string,
    contentType: string,
  ): Promise<void> {
    const file = await stat(sourcePath);
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
        Body: createReadStream(sourcePath),
        ContentLength: file.size,
        ContentType: contentType,
      }),
    );
  }
}
