import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import queueConfig from '../config/queue.config';
import { StorageModule } from './storage.module';

@Module({
  imports: [
    StorageModule,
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
    BullModule.registerQueue({ name: 'video-processing' }),
  ],
})
export class VideosModule {}
