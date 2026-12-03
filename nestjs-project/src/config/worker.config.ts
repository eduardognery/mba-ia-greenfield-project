import { registerAs } from '@nestjs/config';

export const VIDEO_PROCESSING_MAX_ATTEMPTS = 3;
export const VIDEO_PROCESSING_BACKOFF_MS = 1_000;

export default registerAs('worker', () => ({
  concurrency: parseInt(process.env.VIDEO_WORKER_CONCURRENCY || '1', 10),
  ffmpegPath: process.env.FFMPEG_PATH || '/usr/bin/ffmpeg',
  ffprobePath: process.env.FFPROBE_PATH || '/usr/bin/ffprobe',
  processingTimeoutMs: parseInt(
    process.env.VIDEO_PROCESSING_TIMEOUT_MS || '600000',
    10,
  ),
  lockDurationMs: parseInt(
    process.env.VIDEO_PROCESSING_LOCK_DURATION_MS || '660000',
    10,
  ),
  maxAttempts: VIDEO_PROCESSING_MAX_ATTEMPTS,
  backoffDelayMs: VIDEO_PROCESSING_BACKOFF_MS,
}));
