import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { workerEnvValidationSchema } from '../config/env.validation';
import queueConfig from '../config/queue.config';
import databaseConfig from '../config/database.config';
import workerConfig from '../config/worker.config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { StorageModule } from '../videos/storage.module';
import { VideoProcessingOutbox } from '../videos/entities/video-processing-outbox.entity';
import { Video } from '../videos/entities/video.entity';
import { User } from '../users/entities/user.entity';
import { Channel } from '../channels/entities/channel.entity';
import {
  VIDEO_PROCESSING_EVENTS_QUEUE,
  VIDEO_PROCESSING_QUEUE,
} from '../videos/processing/video-processing.events';
import { VideoProcessorService } from '../videos/processing/video-processor.service';
import { VideoProcessingStateService } from '../videos/processing/video-processing-state.service';
import {
  VideoProcessingEventsProcessor,
  VideoProcessingProcessor,
} from './video-processing.processor';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [queueConfig, databaseConfig, workerConfig],
      validationSchema: workerEnvValidationSchema,
      validationOptions: { allowUnknown: true, abortEarly: false },
    }),
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [databaseConfig.KEY],
      useFactory: (config: ConfigType<typeof databaseConfig>) => ({
        type: 'postgres' as const,
        host: config.host,
        port: config.port,
        username: config.username,
        password: config.password,
        database: config.name,
        autoLoadEntities: true,
        synchronize: false,
      }),
    }),
    TypeOrmModule.forFeature([Video, VideoProcessingOutbox, User, Channel]),
    StorageModule,
    BullModule.forRootAsync({
      imports: [ConfigModule],
      inject: [queueConfig.KEY],
      useFactory: (config: ConfigType<typeof queueConfig>) => ({
        connection: {
          host: config.host,
          port: config.port,
          maxRetriesPerRequest: config.maxRetriesPerRequest,
        },
      }),
    }),
    BullModule.registerQueue(
      { name: VIDEO_PROCESSING_QUEUE },
      { name: VIDEO_PROCESSING_EVENTS_QUEUE },
    ),
  ],
  providers: [
    VideoProcessingStateService,
    VideoProcessorService,
    VideoProcessingProcessor,
    VideoProcessingEventsProcessor,
  ],
})
export class WorkerModule {}
