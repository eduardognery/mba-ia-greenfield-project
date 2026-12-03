import { S3Client } from '@aws-sdk/client-s3';
import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { StorageModule } from './storage.module';
import { VideosModule } from './videos.module';

describe('VideosModule', () => {
  let testingModule: TestingModule;

  afterAll(async () => {
    await testingModule?.close();
  });

  it('should compile with storage and BullMQ configuration', async () => {
    testingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        VideosModule,
      ],
    }).compile();

    expect(testingModule).toBeDefined();
    expect(testingModule.select(StorageModule).get(S3Client)).toBeInstanceOf(
      S3Client,
    );
    expect(
      testingModule
        .select(VideosModule)
        .get(getQueueToken('video-processing')),
    ).toBeDefined();
  });
});
