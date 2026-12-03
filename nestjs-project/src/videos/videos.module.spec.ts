import { S3Client } from '@aws-sdk/client-s3';
import { Global, Module } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { StorageModule } from './storage.module';
import { PRESIGNED_S3_CLIENT } from './storage/s3-client.tokens';
import { VideosModule } from './videos.module';

@Global()
@Module({
  providers: [
    {
      provide: DataSource,
      useValue: {
        options: { type: 'postgres' },
        entityMetadatas: [],
        getRepository: jest.fn(() => ({})),
      },
    },
  ],
  exports: [DataSource],
})
class MockDatabaseModule {}

describe('VideosModule', () => {
  let testingModule: TestingModule;

  afterAll(async () => {
    await testingModule?.close();
  });

  it('should compile with storage and BullMQ configuration', async () => {
    testingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        MockDatabaseModule,
        VideosModule,
      ],
    })
      .overrideProvider(getQueueToken('video-processing'))
      .useValue({})
      .compile();

    expect(testingModule).toBeDefined();
    expect(testingModule.select(StorageModule).get(S3Client)).toBeInstanceOf(
      S3Client,
    );
    expect(
      testingModule.select(StorageModule).get(PRESIGNED_S3_CLIENT),
    ).toBeInstanceOf(S3Client);
    expect(
      testingModule.select(VideosModule).get(getQueueToken('video-processing')),
    ).toBeDefined();
  });
});
