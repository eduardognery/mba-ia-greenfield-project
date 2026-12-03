import {
  DeleteObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { randomUUID } from 'node:crypto';
import { AppModule } from '../src/app.module';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { User } from '../src/users/entities/user.entity';
import { Channel } from '../src/channels/entities/channel.entity';
import { Video } from '../src/videos/entities/video.entity';
import { VideoStatus } from '../src/videos/entities/video-status.enum';
import { PRESIGNED_S3_CLIENT } from '../src/videos/storage/s3-client.tokens';

const bucket = process.env.STORAGE_BUCKET || 'videos';

interface VideoDeliveryHttpResponse {
  url: string;
  expiresAt: string;
  acceptRanges: string;
  error?: string;
}

describe('Video delivery API (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let users: Repository<User>;
  let videos: Repository<Video>;
  let jwt: JwtService;
  let s3: S3Client;
  let presignedS3: S3Client;
  let throttlerStorage: ThrottlerStorageService;
  const objectKeys: string[] = [];
  const originalPublicStorageEndpoint = process.env.STORAGE_PUBLIC_ENDPOINT;

  beforeAll(async () => {
    // The E2E process runs inside Docker and must reach MinIO through Compose DNS.
    process.env.STORAGE_PUBLIC_ENDPOINT = 'http://minio:9000';
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(
      new DomainExceptionFilter(),
      new ValidationExceptionFilter(),
    );
    await app.init();
    dataSource = moduleFixture.get(DataSource);
    users = dataSource.getRepository(User);
    videos = dataSource.getRepository(Video);
    jwt = moduleFixture.get(JwtService);
    s3 = moduleFixture.get(S3Client);
    presignedS3 = moduleFixture.get(PRESIGNED_S3_CLIENT);
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
  });

  beforeEach(async () => {
    await dataSource.query('DELETE FROM "video_processing_outbox"');
    await dataSource.query('DELETE FROM "videos"');
    await cleanAllTables(dataSource);
    throttlerStorage.storage.clear();
  });

  afterEach(async () => {
    await Promise.all(
      objectKeys
        .splice(0)
        .map((Key) =>
          s3.send(new DeleteObjectCommand({ Bucket: bucket, Key })),
        ),
    );
  });

  afterAll(async () => {
    await dataSource.query('DELETE FROM "video_processing_outbox"');
    await dataSource.query('DELETE FROM "videos"');
    await cleanAllTables(dataSource);
    await app.close();
    s3.destroy();
    presignedS3.destroy();
    if (originalPublicStorageEndpoint === undefined) {
      delete process.env.STORAGE_PUBLIC_ENDPOINT;
    } else {
      process.env.STORAGE_PUBLIC_ENDPOINT = originalPublicStorageEndpoint;
    }
  });

  async function createOwner(): Promise<{ id: string; token: string }> {
    const user = await users.save(
      users.create({
        email: `video_delivery_${randomUUID()}@example.com`,
        password: 'hashed',
        is_confirmed: true,
      }),
    );
    await dataSource.getRepository(Channel).save(
      dataSource.getRepository(Channel).create({
        name: 'Delivery test channel',
        nickname: `delivery_${user.id.replaceAll('-', '').slice(0, 20)}`,
        user_id: user.id,
      }),
    );
    return {
      id: user.id,
      token: await jwt.signAsync({ sub: user.id, email: user.email }),
    };
  }

  async function createReadyVideo(ownerId: string): Promise<Video> {
    const channel = await dataSource
      .getRepository(Channel)
      .findOneByOrFail({ user_id: ownerId });
    const objectKey = `private/${randomUUID()}/original`;
    objectKeys.push(objectKey);
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: objectKey,
        Body: Buffer.from('0123456789abcde'),
        ContentType: 'video/mp4',
      }),
    );
    return videos.save(
      videos.create({
        channel_id: channel.id,
        status: VideoStatus.READY,
        original_object_key: objectKey,
        file_size: '15',
        duration_seconds: '1',
        width: 160,
        height: 120,
        format: 'mp4',
        thumbnail_object_key: `private/${channel.id}/thumbnail.jpg`,
      }),
    );
  }

  it('should allow anonymous playback and return a signed URL without video bytes', async () => {
    const owner = await createOwner();
    const video = await createReadyVideo(owner.id);

    const response = await request(app.getHttpServer())
      .get(`/videos/${video.id}/playback-url`)
      .expect(200);
    const body = response.body as unknown as VideoDeliveryHttpResponse;
    expect(Object.keys(body).sort()).toEqual([
      'acceptRanges',
      'expiresAt',
      'url',
    ]);
    expect(body.acceptRanges).toBe('bytes');
    expect(body.url).toContain('X-Amz-Signature=');

    const range = await fetch(body.url, {
      headers: { Range: 'bytes=0-3' },
    });
    expect(range.status).toBe(206);
    expect(range.headers.get('content-range')).toBe('bytes 0-3/15');
    expect(await range.text()).toBe('0123');
  });

  it('should sign downloads with attachment disposition and preserve byte ranges', async () => {
    const owner = await createOwner();
    const video = await createReadyVideo(owner.id);
    const response = await request(app.getHttpServer())
      .get(`/videos/${video.id}/download-url`)
      .expect(200);
    const body = response.body as unknown as VideoDeliveryHttpResponse;

    expect(body.acceptRanges).toBe('bytes');
    const range = await fetch(body.url, {
      headers: { Range: 'bytes=4-8' },
    });
    expect(range.status).toBe(206);
    expect(range.headers.get('content-range')).toBe('bytes 4-8/15');
    expect(range.headers.get('content-disposition')).toContain('attachment');
    expect(await range.text()).toBe('45678');
  });

  it('should return VIDEO_NOT_FOUND for unknown or non-ready videos', async () => {
    const owner = await createOwner();
    const processing = await videos.save(
      videos.create({
        channel_id: (
          await dataSource
            .getRepository(Channel)
            .findOneByOrFail({ user_id: owner.id })
        ).id,
        status: VideoStatus.PROCESSING,
        original_object_key: `private/${randomUUID()}/original`,
        file_size: '15',
      }),
    );
    const missingId = '00000000-0000-4000-8000-000000000099';

    for (const videoId of [processing.id, missingId]) {
      for (const path of ['playback-url', 'download-url']) {
        const response = await request(app.getHttpServer())
          .get(`/videos/${videoId}/${path}`)
          .expect(404);
        expect(
          (response.body as unknown as VideoDeliveryHttpResponse).error,
        ).toBe('VIDEO_NOT_FOUND');
      }
    }
  });

  it('should map signer failures to STORAGE_UNAVAILABLE', async () => {
    const owner = await createOwner();
    const video = await createReadyVideo(owner.id);
    const clientConfig = presignedS3.config as unknown as {
      credentials: () => Promise<unknown>;
    };
    const originalCredentials = clientConfig.credentials;
    clientConfig.credentials = () =>
      Promise.reject(new Error('private storage credentials'));

    try {
      const response = await request(app.getHttpServer())
        .get(`/videos/${video.id}/playback-url`)
        .expect(503);
      expect(
        (response.body as unknown as VideoDeliveryHttpResponse).error,
      ).toBe('STORAGE_UNAVAILABLE');
    } finally {
      clientConfig.credentials = originalCredentials;
    }
  });
});
