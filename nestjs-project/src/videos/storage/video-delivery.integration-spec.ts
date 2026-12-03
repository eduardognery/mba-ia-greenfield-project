import {
  CreateBucketCommand,
  DeleteObjectCommand,
  PutObjectCommand,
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
import { VideosDeliveryService } from '../videos-delivery.service';
import { StorageBucketInitializer } from './storage-bucket-initializer';
import { VideoDeliveryService } from './video-delivery.service';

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
  requestChecksumCalculation: 'WHEN_REQUIRED',
  responseChecksumValidation: 'WHEN_REQUIRED',
});

describe('Video delivery (integration)', () => {
  let dataSource: DataSource;
  let users: Repository<User>;
  let videos: Repository<Video>;
  let delivery: VideosDeliveryService;
  const objectKeys: string[] = [];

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
    users = dataSource.getRepository(User);
    videos = dataSource.getRepository(Video);
    const signer = new VideoDeliveryService(s3, storageConfiguration);
    delivery = new VideosDeliveryService(dataSource, signer);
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
    await new StorageBucketInitializer(s3, storageConfiguration).onModuleInit();
  });

  beforeEach(async () => {
    await dataSource.query('DELETE FROM "video_processing_outbox"');
    await dataSource.query('DELETE FROM "videos"');
    await cleanAllTables(dataSource);
    objectKeys.length = 0;
  });

  afterEach(async () => {
    await Promise.all(
      objectKeys.map((Key) =>
        s3.send(new DeleteObjectCommand({ Bucket: bucket, Key })),
      ),
    );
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

  it('should serve signed downloads directly from MinIO with range and attachment headers', async () => {
    const owner = await users.save(
      users.create({
        email: `delivery_${randomUUID()}@example.com`,
        password: 'hashed',
      }),
    );
    const channel = await dataSource.getRepository(Channel).save(
      dataSource.getRepository(Channel).create({
        name: 'Delivery owner',
        nickname: `delivery_${randomUUID()}`,
        user_id: owner.id,
      }),
    );
    const objectKey = `private/${randomUUID()}/original`;
    objectKeys.push(objectKey);
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: objectKey,
        Body: Buffer.from('video-data'),
        ContentType: 'video/mp4',
      }),
    );
    const video = await videos.save(
      videos.create({
        channel_id: channel.id,
        status: VideoStatus.READY,
        original_object_key: objectKey,
        file_size: '10',
        duration_seconds: '1',
        width: 160,
        height: 120,
        format: 'mp4',
        thumbnail_object_key: `private/${channel.id}/thumbnail.jpg`,
      }),
    );

    const playback = await delivery.createPlaybackUrl(video.id);
    expect(playback.acceptRanges).toBe('bytes');
    const rangedPlayback = await fetch(playback.url, {
      headers: { Range: 'bytes=1-3' },
    });
    expect(rangedPlayback.status).toBe(206);
    expect(rangedPlayback.headers.get('content-range')).toBe('bytes 1-3/10');
    expect(await rangedPlayback.text()).toBe('ide');

    const download = await delivery.createDownloadUrl(video.id);
    const rangedDownload = await fetch(download.url, {
      headers: {
        Origin: 'https://streamtube.example',
        Range: 'bytes=0-3',
      },
    });
    expect(rangedDownload.status).toBe(206);
    expect(rangedDownload.headers.get('content-range')).toBe('bytes 0-3/10');
    expect(rangedDownload.headers.get('content-disposition')).toContain(
      'attachment',
    );
    expect(rangedDownload.headers.get('access-control-allow-origin')).toBe(
      'https://streamtube.example',
    );
    expect(
      rangedDownload.headers.get('access-control-expose-headers'),
    ).toContain('Content-Range');
    expect(await rangedDownload.text()).toBe('vide');
  });
});
