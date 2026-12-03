import * as Joi from 'joi';

const applicationEnvValidationSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default('development'),
  PORT: Joi.number().port().default(3000),
  DB_HOST: Joi.string().default('localhost'),
  DB_PORT: Joi.number().default(5432),
  DB_USERNAME: Joi.string().required(),
  DB_PASSWORD: Joi.string().required(),
  DB_NAME: Joi.string().required(),
  JWT_SECRET: Joi.string().required(),
  JWT_REFRESH_SECRET: Joi.string().required(),
  JWT_ACCESS_EXPIRATION: Joi.string().default('15m'),
  JWT_REFRESH_EXPIRATION: Joi.string().default('7d'),
  CONFIRMATION_TOKEN_EXPIRATION_HOURS: Joi.number().default(1),
  PASSWORD_RESET_TOKEN_EXPIRATION_HOURS: Joi.number().default(1),
  APP_URL: Joi.string().uri().default('http://localhost:3000'),
  MAIL_HOST: Joi.string().default('mailpit'),
  MAIL_PORT: Joi.number().default(1025),
  MAIL_FROM: Joi.string().default('"StreamTube" <noreply@streamtube.com>'),
  SWAGGER_ENABLED: Joi.string().valid('true', 'false').default('false'),
});

export const mediaEnvValidationSchema = Joi.object({
  STORAGE_ENDPOINT: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .required(),
  STORAGE_PUBLIC_ENDPOINT: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .default('http://localhost:9000'),
  STORAGE_REGION: Joi.string().trim().min(1).required(),
  STORAGE_BUCKET: Joi.string().trim().min(1).required(),
  STORAGE_CORS_ALLOWED_ORIGIN: Joi.string().trim().min(1).default('*'),
  STORAGE_ACCESS_KEY: Joi.string().trim().min(1).required(),
  STORAGE_SECRET_KEY: Joi.string().min(1).required(),
  REDIS_HOST: Joi.string().hostname().required(),
  REDIS_PORT: Joi.number().port().required(),
});

export const workerEnvValidationSchema = mediaEnvValidationSchema.concat(
  Joi.object({
    DB_HOST: Joi.string().hostname().default('db'),
    DB_PORT: Joi.number().port().default(5432),
    DB_USERNAME: Joi.string().required(),
    DB_PASSWORD: Joi.string().required(),
    DB_NAME: Joi.string().required(),
    VIDEO_WORKER_CONCURRENCY: Joi.number().integer().min(1).default(1),
    VIDEO_PROCESSING_TIMEOUT_MS: Joi.number()
      .integer()
      .min(1000)
      .default(600000),
    VIDEO_PROCESSING_LOCK_DURATION_MS: Joi.number()
      .integer()
      .min(Joi.ref('VIDEO_PROCESSING_TIMEOUT_MS'))
      .default(660000),
    FFMPEG_PATH: Joi.string().trim().min(1).required(),
    FFPROBE_PATH: Joi.string().trim().min(1).required(),
  }),
);

export const envValidationSchema = applicationEnvValidationSchema.concat(
  mediaEnvValidationSchema,
);
