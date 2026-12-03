import {
  CreateBucketCommand,
  HeadBucketCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { type ConfigType } from '@nestjs/config';
import storageConfig from '../../config/storage.config';

@Injectable()
export class StorageBucketInitializer implements OnModuleInit {
  constructor(
    private readonly s3: S3Client,
    @Inject(storageConfig.KEY)
    private readonly config: ConfigType<typeof storageConfig>,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.s3.send(new HeadBucketCommand({ Bucket: this.config.bucket }));
    } catch (error) {
      const response = error as {
        name?: string;
        $metadata?: { httpStatusCode?: number };
      };
      const missing =
        ['NotFound', 'NoSuchBucket', '404'].includes(response.name || '') ||
        response.$metadata?.httpStatusCode === 404;
      if (!missing) throw error;
      try {
        await this.s3.send(
          new CreateBucketCommand({ Bucket: this.config.bucket }),
        );
      } catch (createError) {
        const code = (createError as { name?: string }).name;
        if (
          !['BucketAlreadyExists', 'BucketAlreadyOwnedByYou'].includes(
            code || '',
          )
        ) {
          throw createError;
        }
      }
    }
  }
}
