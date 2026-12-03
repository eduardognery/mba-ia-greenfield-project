import {
  CreateMultipartUploadCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { Test, type TestingModule } from '@nestjs/testing';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import storageConfig from '../../config/storage.config';
import { PRESIGNED_S3_CLIENT } from './s3-client.tokens';
import {
  VideoStorageService,
  MAX_MULTIPART_PARTS,
} from './video-storage.service';

jest.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: jest.fn().mockResolvedValue('https://minio.test/signed-part'),
}));

describe('VideoStorageService', () => {
  let moduleRef: TestingModule;
  let service: VideoStorageService;
  let send: jest.Mock;
  let presignedClient: { send: jest.Mock };

  beforeEach(async () => {
    send = jest.fn().mockResolvedValue({ UploadId: 'upload-id' });
    presignedClient = { send };
    moduleRef = await Test.createTestingModule({
      providers: [
        VideoStorageService,
        { provide: S3Client, useValue: { send } },
        { provide: PRESIGNED_S3_CLIENT, useValue: presignedClient },
        { provide: storageConfig.KEY, useValue: { bucket: 'videos' } },
      ],
    }).compile();
    service = moduleRef.get(VideoStorageService);
  });

  afterEach(async () => moduleRef.close());

  it('should initiate multipart upload with the bucket, key, and content type', async () => {
    await expect(
      service.initiate('private/opaque/original', 'video/mp4'),
    ).resolves.toBe('upload-id');
    const calls = send.mock.calls as unknown as [unknown[]][];
    const command = calls[0]?.[0] as unknown as CreateMultipartUploadCommand;
    expect(command).toBeInstanceOf(CreateMultipartUploadCommand);
    expect(command.input).toMatchObject({
      Bucket: 'videos',
      Key: 'private/opaque/original',
      ContentType: 'video/mp4',
    });
  });

  it('should generate a limited presigned URL for a valid part number', async () => {
    await expect(
      service.signPart('private/opaque/original', 'upload-id', 3),
    ).resolves.toBe('https://minio.test/signed-part');
    expect(getSignedUrl).toHaveBeenCalledWith(
      presignedClient,
      expect.any(UploadPartCommand),
      { expiresIn: 300 },
    );
    await expect(
      Promise.resolve().then(() =>
        service.signPart('key', 'upload-id', MAX_MULTIPART_PARTS + 1),
      ),
    ).rejects.toThrow(/supported range/);
  });
});
