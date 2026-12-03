import { S3Client } from '@aws-sdk/client-s3';
import { Test, type TestingModule } from '@nestjs/testing';
import storageConfig from '../../config/storage.config';
import { PRESIGNED_S3_CLIENT } from './s3-client.tokens';
import {
  VideoDeliveryService,
  VIDEO_DELIVERY_URL_TTL_SECONDS,
} from './video-delivery.service';

describe('VideoDeliveryService', () => {
  let moduleRef: TestingModule;
  let service: VideoDeliveryService;
  let s3: S3Client;

  beforeAll(async () => {
    s3 = new S3Client({
      endpoint: 'http://minio.test:9000',
      region: 'us-east-1',
      forcePathStyle: true,
      credentials: {
        accessKeyId: 'streamtube',
        secretAccessKey: 'streamtube-secret',
      },
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    });
    moduleRef = await Test.createTestingModule({
      providers: [
        VideoDeliveryService,
        { provide: PRESIGNED_S3_CLIENT, useValue: s3 },
        { provide: storageConfig.KEY, useValue: { bucket: 'videos' } },
      ],
    }).compile();
    service = moduleRef.get(VideoDeliveryService);
  });

  afterAll(async () => {
    await moduleRef.close();
    s3.destroy();
  });

  it('should sign private playback objects with a short expiration and byte-range metadata', async () => {
    const startedAt = Date.now();
    const result = await service.signPlayback('private/video-1/original');
    const signedUrl = new URL(result.url);

    expect(signedUrl.searchParams.get('X-Amz-Expires')).toBe(
      String(VIDEO_DELIVERY_URL_TTL_SECONDS),
    );
    expect(signedUrl.pathname).toContain('/videos/private/video-1/original');
    expect(signedUrl.hostname).toBe('minio.test');
    expect(result.acceptRanges).toBe('bytes');
    expect(result.expiresAt.getTime()).toBeGreaterThanOrEqual(
      startedAt + VIDEO_DELIVERY_URL_TTL_SECONDS * 1000,
    );
    expect(result.expiresAt.getTime()).toBeLessThanOrEqual(
      Date.now() + VIDEO_DELIVERY_URL_TTL_SECONDS * 1000,
    );
  });

  it('should sign download URLs with attachment disposition', async () => {
    const result = await service.signDownload(
      'private/video-1/original',
      'video-1',
    );
    const signedUrl = new URL(result.url);

    expect(signedUrl.searchParams.get('response-content-disposition')).toBe(
      'attachment; filename="video-video-1"',
    );
    expect(signedUrl.searchParams.get('X-Amz-Expires')).toBe('300');
    expect(result.acceptRanges).toBe('bytes');
  });
});
