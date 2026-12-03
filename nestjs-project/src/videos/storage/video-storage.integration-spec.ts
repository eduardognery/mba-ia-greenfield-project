import {
  CreateBucketCommand,
  DeleteObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { randomUUID } from 'node:crypto';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { VideoProcessingOutbox } from '../entities/video-processing-outbox.entity';
import { Video } from '../entities/video.entity';
import { VideoStatus } from '../entities/video-status.enum';
import { VideoStorageService } from './video-storage.service';
import { VideosService } from '../videos.service';

const ENTITIES = [
  User,
  Channel,
  RefreshToken,
  VerificationToken,
  Video,
  VideoProcessingOutbox,
];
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

describe('VideoStorageService (integration)', () => {
  let dataSource: DataSource;
  let videos: Repository<Video>;
  let users: Repository<User>;
  let service: VideoStorageService;
  let videosService: VideosService;

  beforeAll(async () => {
    dataSource = createTestDataSource(ENTITIES);
    await dataSource.initialize();
    videos = dataSource.getRepository(Video);
    users = dataSource.getRepository(User);
    service = new VideoStorageService(s3, s3, storageConfiguration);
    videosService = new VideosService(dataSource, service);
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

  beforeEach(async () => {
    await dataSource.query('DELETE FROM "video_processing_outbox"');
    await dataSource.query('DELETE FROM "videos"');
    await cleanAllTables(dataSource);
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await dataSource.query('DELETE FROM "video_processing_outbox"');
      await dataSource.query('DELETE FROM "videos"');
      await cleanAllTables(dataSource);
      await dataSource.destroy();
    }
    s3.destroy();
  });

  it('should upload a part directly to MinIO, complete idempotently, and create one outbox event', async () => {
    const owner = await users.save(
      users.create({
        email: `video_upload_${randomUUID()}@example.com`,
        password: 'hashed',
      }),
    );
    await dataSource.getRepository(Channel).save(
      dataSource.getRepository(Channel).create({
        name: 'Upload owner',
        nickname: `upload_${randomUUID()}`,
        user_id: owner.id,
      }),
    );
    const result = await videosService.createUpload(owner.id, {
      fileName: 'clip.mp4',
      contentType: 'video/mp4',
      fileSize: 4,
    });
    const video = await videos.findOneByOrFail({ id: result.id });
    expect(video.status).toBe(VideoStatus.UPLOADING);
    expect(video.multipart_upload_id).toBe(result.uploadId);
    const { parts } = await videosService.signUploadParts(
      owner.id,
      video.id,
      [1],
    );
    const [part] = parts;
    const uploadResponse = await fetch(part.uploadUrl, {
      method: 'PUT',
      body: Buffer.from('test'),
    });
    expect(uploadResponse.ok).toBe(true);
    const etag = uploadResponse.headers.get('etag');
    expect(etag).toBeTruthy();
    const completedParts = [{ partNumber: 1, etag: etag! }];
    try {
      const completed = await videosService.completeUpload(
        owner.id,
        video.id,
        completedParts,
      );
      const repeated = await videosService.completeUpload(
        owner.id,
        video.id,
        completedParts,
      );
      expect(completed.status).toBe(VideoStatus.QUEUED);
      expect(repeated.status).toBe(VideoStatus.QUEUED);
      expect(
        await dataSource
          .getRepository(VideoProcessingOutbox)
          .countBy({ video_id: video.id }),
      ).toBe(1);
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
