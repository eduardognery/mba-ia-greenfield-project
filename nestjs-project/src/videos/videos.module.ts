import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import queueConfig from '../config/queue.config';
import { VideoProcessingOutbox } from './entities/video-processing-outbox.entity';
import { Video } from './entities/video.entity';
import { VideoProcessingPublisher } from './processing/video-processing-publisher';
import { VIDEO_PROCESSING_QUEUE } from './processing/video-processing.events';
import { StorageModule } from './storage.module';
import { VideosController } from './videos.controller';
import { VideosDeliveryService } from './videos-delivery.service';
import { VideosService } from './videos.service';

@Module({
  imports: [
    StorageModule,
    TypeOrmModule.forFeature([Video, VideoProcessingOutbox]),
    BullModule.forRootAsync({
      imports: [ConfigModule.forFeature(queueConfig)],
      inject: [queueConfig.KEY],
      useFactory: (config: ConfigType<typeof queueConfig>) => ({
        connection: {
          host: config.host,
          port: config.port,
          maxRetriesPerRequest: config.maxRetriesPerRequest,
        },
      }),
    }),
    BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE }),
  ],
  controllers: [VideosController],
  providers: [VideosService, VideosDeliveryService, VideoProcessingPublisher],
  exports: [VideosService],
})
export class VideosModule {}
