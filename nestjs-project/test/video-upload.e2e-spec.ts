import {
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  HeadObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { AppModule } from '../src/app.module';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { User } from '../src/users/entities/user.entity';
import { Channel } from '../src/channels/entities/channel.entity';
import { VideoProcessingOutbox } from '../src/videos/entities/video-processing-outbox.entity';
import { Video } from '../src/videos/entities/video.entity';
import { VideoStatus } from '../src/videos/entities/video-status.enum';

describe('Video upload API (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let users: Repository<User>;
  let videos: Repository<Video>;
  let outbox: Repository<VideoProcessingOutbox>;
  let jwt: JwtService;
  let s3: S3Client;
  let send: jest.Mock;
  let throttlerStorage: ThrottlerStorageService;

  interface VideoUploadHttpResponse {
    id?: string;
    status?: string;
    error?: string;
    parts?: Array<{
      partNumber: number;
      uploadUrl: string;
      expiresAt: string;
    }>;
  }

  beforeAll(async () => {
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
    outbox = dataSource.getRepository(VideoProcessingOutbox);
    jwt = moduleFixture.get(JwtService);
    s3 = moduleFixture.get(S3Client);
    send = jest.spyOn(s3, 'send') as unknown as jest.Mock;
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
  });

  afterAll(async () => {
    await dataSource.query('DELETE FROM "video_processing_outbox"');
    await dataSource.query('DELETE FROM "videos"');
    await cleanAllTables(dataSource);
    await app.close();
  });

  beforeEach(async () => {
    await dataSource.query('DELETE FROM "video_processing_outbox"');
    await dataSource.query('DELETE FROM "videos"');
    await cleanAllTables(dataSource);
    throttlerStorage.storage.clear();
    send.mockImplementation((command: unknown) => {
      if (command instanceof CreateMultipartUploadCommand) {
        return Promise.resolve({ UploadId: 'test-upload-id' });
      }
      if (command instanceof CompleteMultipartUploadCommand) {
        return Promise.resolve({ Location: 'http://minio.test/object' });
      }
      if (command instanceof HeadObjectCommand)
        return Promise.resolve({ ContentLength: 4 });
      return Promise.resolve({});
    });
  });

  async function createUser(
    email: string,
  ): Promise<{ id: string; token: string }> {
    const user = await users.save(
      users.create({ email, password: 'hash', is_confirmed: true }),
    );
    await dataSource.getRepository(Channel).save(
      dataSource.getRepository(Channel).create({
        name: 'Video test channel',
        nickname: `video_${user.id.replaceAll('-', '').slice(0, 20)}`,
        user_id: user.id,
      }),
    );
    return {
      id: user.id,
      token: await jwt.signAsync({ sub: user.id, email: user.email }),
    };
  }

  async function createUpload(token: string): Promise<string> {
    const response = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${token}`)
      .send({ fileName: 'clip.mp4', contentType: 'video/mp4', fileSize: 4 })
      .expect(201);
    const body = response.body as unknown as VideoUploadHttpResponse;
    if (!body.id)
      throw new Error('Video upload response did not include an id');
    return body.id;
  }

  it('requires authentication and rejects invalid upload metadata before storage', async () => {
    const user = await createUser('video-upload-auth@example.com');
    const unknownId = '00000000-0000-4000-8000-000000000099';
    await request(app.getHttpServer())
      .post('/videos')
      .send({ fileName: 'clip.mp4', contentType: 'video/mp4', fileSize: 4 })
      .expect(401);
    await request(app.getHttpServer())
      .post(`/videos/${unknownId}/upload-parts`)
      .send({ partNumbers: [1] })
      .expect(401);
    await request(app.getHttpServer())
      .post(`/videos/${unknownId}/complete-upload`)
      .send({ parts: [{ partNumber: 1, etag: '"part"' }] })
      .expect(401);
    await request(app.getHttpServer())
      .post(`/videos/${unknownId}/retry-processing`)
      .expect(401);
    await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        fileName: 'clip.exe',
        contentType: 'application/octet-stream',
        fileSize: 4,
      })
      .expect(400);
    await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        fileName: 'too-large.mp4',
        contentType: 'video/mp4',
        fileSize: 10 * 1024 * 1024 * 1024 + 1,
      })
      .expect(400);
    expect(send).not.toHaveBeenCalled();
  });

  it('creates uploads and signs only valid part numbers for the owner', async () => {
    const owner = await createUser('video-upload-owner@example.com');
    const other = await createUser('video-upload-other@example.com');
    const videoId = await createUpload(owner.token);

    const created = await videos.findOneByOrFail({ id: videoId });
    expect(created.status).toBe(VideoStatus.UPLOADING);
    expect(created.channel_id).toBe(
      (
        await dataSource
          .getRepository(Channel)
          .findOneByOrFail({ user_id: owner.id })
      ).id,
    );
    expect(created.original_object_key).toMatch(
      /^private\/[0-9a-f-]+\/original$/,
    );

    const signed = await request(app.getHttpServer())
      .post(`/videos/${videoId}/upload-parts`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ partNumbers: [1] })
      .expect(200);
    const signedBody = signed.body as unknown as VideoUploadHttpResponse;
    expect(signedBody.parts).toHaveLength(1);
    expect(signedBody.parts![0]).toMatchObject({
      partNumber: 1,
      uploadUrl: expect.stringContaining(
        'X-Amz-Signature=',
      ) as unknown as string,
    });
    expect(new URL(signedBody.parts![0].uploadUrl).host).toBe(
      new URL(process.env.STORAGE_PUBLIC_ENDPOINT || 'http://localhost:9000')
        .host,
    );

    await request(app.getHttpServer())
      .post(`/videos/${videoId}/upload-parts`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ partNumbers: [1, 1] })
      .expect(400);
    const forbidden = await request(app.getHttpServer())
      .post(`/videos/${videoId}/upload-parts`)
      .set('Authorization', `Bearer ${other.token}`)
      .send({ partNumbers: [1] })
      .expect(403);
    expect((forbidden.body as unknown as VideoUploadHttpResponse).error).toBe(
      'VIDEO_FORBIDDEN',
    );
  });

  it('completes once, queues the video, and creates one outbox event', async () => {
    const owner = await createUser('video-upload-complete@example.com');
    const other = await createUser('video-upload-complete-other@example.com');
    const videoId = await createUpload(owner.token);
    const manifest = { parts: [{ partNumber: 1, etag: '"part-etag"' }] };

    const forbidden = await request(app.getHttpServer())
      .post(`/videos/${videoId}/complete-upload`)
      .set('Authorization', `Bearer ${other.token}`)
      .send(manifest)
      .expect(403);
    expect((forbidden.body as unknown as VideoUploadHttpResponse).error).toBe(
      'VIDEO_FORBIDDEN',
    );

    const completed = await request(app.getHttpServer())
      .post(`/videos/${videoId}/complete-upload`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send(manifest)
      .expect(202);
    expect(completed.body as unknown as VideoUploadHttpResponse).toEqual({
      id: videoId,
      status: 'queued',
    });

    const repeated = await request(app.getHttpServer())
      .post(`/videos/${videoId}/complete-upload`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send(manifest)
      .expect(202);
    expect((repeated.body as unknown as VideoUploadHttpResponse).status).toBe(
      'queued',
    );
    expect(await outbox.countBy({ video_id: videoId })).toBe(1);
    expect(send).toHaveBeenCalledWith(expect.any(CreateMultipartUploadCommand));
  });

  it('maps rejected manifests and unknown video identifiers to their contract errors', async () => {
    const owner = await createUser('video-upload-errors@example.com');
    const videoId = await createUpload(owner.token);
    send.mockImplementation((command: unknown) => {
      if (command instanceof CompleteMultipartUploadCommand) {
        return Promise.reject(
          Object.assign(new Error('Invalid part'), { name: 'InvalidPart' }),
        );
      }
      if (command instanceof HeadObjectCommand) {
        return Promise.reject(
          Object.assign(new Error('Not found'), { name: 'NotFound' }),
        );
      }
      return Promise.resolve({ UploadId: 'test-upload-id' });
    });
    const incomplete = await request(app.getHttpServer())
      .post(`/videos/${videoId}/complete-upload`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ parts: [{ partNumber: 1, etag: '"missing-part"' }] })
      .expect(422);
    expect((incomplete.body as unknown as VideoUploadHttpResponse).error).toBe(
      'UPLOAD_INCOMPLETE',
    );

    const missing = await request(app.getHttpServer())
      .post('/videos/00000000-0000-4000-8000-000000000099/upload-parts')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ partNumbers: [1] })
      .expect(404);
    expect((missing.body as unknown as VideoUploadHttpResponse).error).toBe(
      'VIDEO_NOT_FOUND',
    );
    const missingRetry = await request(app.getHttpServer())
      .post('/videos/00000000-0000-4000-8000-000000000099/retry-processing')
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(404);
    expect(
      (missingRetry.body as unknown as VideoUploadHttpResponse).error,
    ).toBe('VIDEO_NOT_FOUND');
  });

  it('retries failed videos only when the caller owns a retained source object', async () => {
    const owner = await createUser('video-upload-retry@example.com');
    const other = await createUser('video-upload-retry-other@example.com');
    const failed = await videos.save(
      videos.create({
        channel_id: (
          await dataSource
            .getRepository(Channel)
            .findOneByOrFail({ user_id: owner.id })
        ).id,
        status: VideoStatus.FAILED,
        original_object_key: 'private/retained/source',
        file_size: '4',
      }),
    );
    const retried = await request(app.getHttpServer())
      .post(`/videos/${failed.id}/retry-processing`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(202);
    expect(retried.body as unknown as VideoUploadHttpResponse).toEqual({
      id: failed.id,
      status: 'queued',
    });
    expect(await outbox.countBy({ video_id: failed.id })).toBe(1);

    const forbidden = await request(app.getHttpServer())
      .post(`/videos/${failed.id}/retry-processing`)
      .set('Authorization', `Bearer ${other.token}`)
      .expect(403);
    expect((forbidden.body as unknown as VideoUploadHttpResponse).error).toBe(
      'VIDEO_FORBIDDEN',
    );

    const notFailed = await videos.save(
      videos.create({
        channel_id: (
          await dataSource
            .getRepository(Channel)
            .findOneByOrFail({ user_id: owner.id })
        ).id,
        status: VideoStatus.UPLOADING,
        original_object_key: 'private/uploading/source',
        file_size: '4',
      }),
    );
    const notRetryable = await request(app.getHttpServer())
      .post(`/videos/${notFailed.id}/retry-processing`)
      .set('Authorization', `Bearer ${owner.token}`)
      .expect(409);
    expect(
      (notRetryable.body as unknown as VideoUploadHttpResponse).error,
    ).toBe('VIDEO_NOT_RETRYABLE');
  });
});
