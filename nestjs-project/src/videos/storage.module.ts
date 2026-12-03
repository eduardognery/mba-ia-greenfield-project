import { S3Client } from '@aws-sdk/client-s3';
import { Module } from '@nestjs/common';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import storageConfig from '../config/storage.config';
import { Video } from './entities/video.entity';
import { StorageBucketInitializer } from './storage/storage-bucket-initializer';
import { VideoDeliveryService } from './storage/video-delivery.service';
import { VideoStorageService } from './storage/video-storage.service';

@Module({
  imports: [
    ConfigModule.forFeature(storageConfig),
    TypeOrmModule.forFeature([Video]),
  ],
  providers: [
    {
      provide: S3Client,
      inject: [storageConfig.KEY],
      useFactory: (config: ConfigType<typeof storageConfig>) =>
        new S3Client({
          endpoint: config.endpoint,
          region: config.region,
          credentials: {
            accessKeyId: config.accessKeyId,
            secretAccessKey: config.secretAccessKey,
          },
          forcePathStyle: config.forcePathStyle,
          requestChecksumCalculation: 'WHEN_REQUIRED',
          responseChecksumValidation: 'WHEN_REQUIRED',
        }),
    },
    VideoStorageService,
    VideoDeliveryService,
    StorageBucketInitializer,
  ],
  exports: [S3Client, VideoStorageService, VideoDeliveryService],
})
export class StorageModule {}
