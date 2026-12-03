import storageConfig from './storage.config';
import { mediaEnvValidationSchema } from './env.validation';

const storageEnvKeys = [
  'STORAGE_ENDPOINT',
  'STORAGE_PUBLIC_ENDPOINT',
  'STORAGE_REGION',
  'STORAGE_BUCKET',
  'STORAGE_CORS_ALLOWED_ORIGIN',
  'STORAGE_ACCESS_KEY',
  'STORAGE_SECRET_KEY',
] as const;

const originalEnvironment = Object.fromEntries(
  storageEnvKeys.map((key) => [key, process.env[key]]),
);

describe('storageConfig', () => {
  beforeEach(() => {
    for (const key of storageEnvKeys) {
      delete process.env[key];
    }
  });

  afterAll(() => {
    for (const key of storageEnvKeys) {
      const originalValue = originalEnvironment[key];
      if (originalValue === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = originalValue;
      }
    }
  });

  it('should provide local defaults and path-style addressing', () => {
    expect(storageConfig()).toEqual({
      endpoint: 'http://minio:9000',
      publicEndpoint: 'http://localhost:9000',
      region: 'us-east-1',
      bucket: 'videos',
      corsAllowedOrigin: '*',
      accessKeyId: '',
      secretAccessKey: '',
      forcePathStyle: true,
    });
  });

  it('should map storage environment variables', () => {
    process.env.STORAGE_ENDPOINT = 'http://minio:9000';
    process.env.STORAGE_PUBLIC_ENDPOINT = 'https://media.streamtube.example';
    process.env.STORAGE_REGION = 'us-west-2';
    process.env.STORAGE_BUCKET = 'streamtube';
    process.env.STORAGE_CORS_ALLOWED_ORIGIN = 'https://frontend.example';
    process.env.STORAGE_ACCESS_KEY = 'local-access-key';
    process.env.STORAGE_SECRET_KEY = 'local-secret-key';

    expect(storageConfig()).toEqual({
      endpoint: 'http://minio:9000',
      publicEndpoint: 'https://media.streamtube.example',
      region: 'us-west-2',
      bucket: 'streamtube',
      corsAllowedOrigin: 'https://frontend.example',
      accessKeyId: 'local-access-key',
      secretAccessKey: 'local-secret-key',
      forcePathStyle: true,
    });
  });

  it('should reject a malformed storage endpoint and missing credentials', () => {
    const { error } = mediaEnvValidationSchema.validate(
      {
        STORAGE_ENDPOINT: 'minio:9000',
        STORAGE_REGION: 'us-east-1',
        STORAGE_BUCKET: 'videos',
        REDIS_HOST: 'redis',
        REDIS_PORT: 6379,
      },
      { abortEarly: false },
    );

    expect(error?.message).toContain('STORAGE_ENDPOINT');
    expect(error?.message).toContain('STORAGE_ACCESS_KEY');
    expect(error?.message).toContain('STORAGE_SECRET_KEY');
  });
});
