import { mediaEnvValidationSchema } from './env.validation';
import queueConfig from './queue.config';

const queueEnvKeys = ['REDIS_HOST', 'REDIS_PORT'] as const;
const originalEnvironment = Object.fromEntries(
  queueEnvKeys.map((key) => [key, process.env[key]]),
);

describe('queueConfig', () => {
  beforeEach(() => {
    for (const key of queueEnvKeys) {
      delete process.env[key];
    }
  });

  afterAll(() => {
    for (const key of queueEnvKeys) {
      const originalValue = originalEnvironment[key];
      if (originalValue === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = originalValue;
      }
    }
  });

  it('should default to the Compose Redis service with worker-safe retries', () => {
    expect(queueConfig()).toEqual({
      host: 'redis',
      port: 6379,
      maxRetriesPerRequest: null,
    });
  });

  it('should map Redis environment variables to connection options', () => {
    process.env.REDIS_HOST = 'queue';
    process.env.REDIS_PORT = '6380';

    expect(queueConfig()).toEqual({
      host: 'queue',
      port: 6380,
      maxRetriesPerRequest: null,
    });
  });

  it('should reject missing or invalid Redis connection settings', () => {
    const { error } = mediaEnvValidationSchema.validate(
      {
        STORAGE_ENDPOINT: 'http://minio:9000',
        STORAGE_REGION: 'us-east-1',
        STORAGE_BUCKET: 'videos',
        STORAGE_ACCESS_KEY: 'local-access-key',
        STORAGE_SECRET_KEY: 'local-secret-key',
        REDIS_PORT: 70000,
      },
      { abortEarly: false },
    );

    expect(error?.message).toContain('REDIS_HOST');
    expect(error?.message).toContain('REDIS_PORT');
  });
});
