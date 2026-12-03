import {
  CreateBucketCommand,
  DeleteObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { VideoProcessingOutbox } from './entities/video-processing-outbox.entity';
import { Video } from './entities/video.entity';
import { VideoStatus } from './entities/video-status.enum';
import { VideoStorageService } from './storage/video-storage.service';
import { VideosService } from './videos.service';

const endpoint = process.env.STORAGE_ENDPOINT || 'http://minio:9000';
const bucket = process.env.STORAGE_BUCKET || 'videos';
const storageConfiguration = {
  endpoint,
  publicEndpoint: endpoint,
  region: process.env.STORAGE_REGION || 'us-east-1',
  bucket,
  corsAllowedOrigin: process.env.STORAGE_CORS_ALLOWED_ORIGIN || '*',
  accessKeyId: process.env.STORAGE_ACCESS_KEY || 'streamtube',
  secretAccessKey: process.env.STORAGE_SECRET_KEY || 'streamtube-minio-local',
  forcePathStyle: true,
};
const s3 = new S3Client({
  endpoint: storageConfiguration.endpoint,
  region: storageConfiguration.region,
  credentials: {
    accessKeyId: storageConfiguration.accessKeyId,
    secretAccessKey: storageConfiguration.secretAccessKey,
  },
  forcePathStyle: true,
});

describe('Video upload completion transaction (integration)', () => {
  let dataSource: DataSource;
  let storage: VideoStorageService;
  let videosService: VideosService;

  beforeAll(async () => {
    dataSource = createTestDataSource([
      User,
      Channel,
      RefreshToken,
      VerificationToken,
      Video,
      VideoProcessingOutbox,
    ]);
    await dataSource.initialize();
    storage = new VideoStorageService(s3, s3, storageConfiguration);
    videosService = new VideosService(dataSource, storage);
    try {
      await s3.send(new CreateBucketCommand({ Bucket: bucket }));
    } catch (error) {
      if (
        !['BucketAlreadyOwnedByYou', 'BucketAlreadyExists'].includes(
          (error as { name?: string }).name || '',
        )
      )
        throw error;
    }
  });

  afterEach(async () => {
    await dataSource.query(
      'ALTER TABLE "video_processing_outbox" DROP CONSTRAINT IF EXISTS "CHK_reject_upload_outbox"',
    );
    await dataSource.query('DELETE FROM "video_processing_outbox"');
    await dataSource.query('DELETE FROM "videos"');
    await cleanAllTables(dataSource);
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) await dataSource.destroy();
    s3.destroy();
  });

  it('should roll back the video status when outbox insertion fails', async () => {
    const users = dataSource.getRepository(User);
    const owner = await users.save(
      users.create({
        email: `video_tx_${randomUUID()}@example.com`,
        password: 'hashed',
      }),
    );
    await dataSource.getRepository(Channel).save(
      dataSource.getRepository(Channel).create({
        name: 'Transaction owner',
        nickname: `tx_${randomUUID()}`,
        user_id: owner.id,
      }),
    );
    const upload = await videosService.createUpload(owner.id, {
      fileName: 'tiny.mp4',
      contentType: 'video/mp4',
      fileSize: 4,
    });
    const video = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ id: upload.id });
    const { parts: signedParts } = await videosService.signUploadParts(
      owner.id,
      video.id,
      [1],
    );
    const [{ uploadUrl }] = signedParts;
    const partResponse = await fetch(uploadUrl, {
      method: 'PUT',
      body: Buffer.from('test'),
    });
    const etag = partResponse.headers.get('etag');
    expect(partResponse.ok).toBe(true);
    await dataSource.query(
      'ALTER TABLE "video_processing_outbox" ADD CONSTRAINT "CHK_reject_upload_outbox" CHECK ("event_type" <> \'video.processing.requested\')',
    );
    try {
      await expect(
        videosService.completeUpload(owner.id, video.id, [
          { partNumber: 1, etag: etag! },
        ]),
      ).rejects.toThrow();
      const unchanged = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ id: video.id });
      expect(unchanged.status).toBe(VideoStatus.UPLOADING);
      expect(
        await dataSource
          .getRepository(VideoProcessingOutbox)
          .countBy({ video_id: video.id }),
      ).toBe(0);
    } finally {
      await s3.send(
        new DeleteObjectCommand({
          Bucket: bucket,
          Key: video.original_object_key,
        }),
      );
    }
  });
});
