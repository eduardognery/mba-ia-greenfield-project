---
libs:
  "@aws-sdk/client-s3":
    version: "^3.1179.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-11-29T21:47:30Z"
  "@aws-sdk/s3-request-presigner":
    version: "^3.1179.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-11-29T21:47:30Z"
  "@nestjs/bullmq":
    version: "^11.0.5"
    context7_id: "/nestjs/bull"
    fetched_at: "2026-11-29T21:47:30Z"
  "bullmq":
    version: "^6.7.10"
    context7_id: "/taskforcesh/bullmq"
    fetched_at: "2026-11-29T21:47:30Z"
  "ioredis":
    version: "^5.11.1"
    context7_id: "/redis/ioredis"
    fetched_at: "2026-11-29T21:47:30Z"
  "ffmpeg":
    version: "system binary; pin in worker image"
    context7_id: "/websites/ffmpeg_documentation"
    fetched_at: "2026-11-29T21:47:30Z"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-11-29T21:48:34.6130181Z"
---

# Library References — Phase 03 Videos

## `@aws-sdk/client-s3`

Use the modular `S3Client` with explicit commands for multipart lifecycle: initiate, upload parts, complete, and abort. Keep only object keys and upload state in application data; do not buffer 10GB files in the API. [AWS SDK for JavaScript v3 S3 client](https://github.com/aws/aws-sdk-js-v3/tree/main/clients/client-s3)

## `@aws-sdk/s3-request-presigner`

Use `getSignedUrl` with a scoped S3 command to issue short-lived URLs for an individual upload part or a `GetObject` delivery. Preserve part numbers and returned ETags for multipart completion, and configure storage CORS to expose ETag to the future browser client. For playback, sign `GetObject` and preserve the client's `Range` header when the object store serves byte ranges. [S3 request presigner](https://github.com/aws/aws-sdk-js-v3/tree/main/packages/s3-request-presigner)

## `@nestjs/bullmq`

Register the named queue with `BullModule`; use a `@Processor` class extending `WorkerHost` for the processing consumer. Keep the queue producer in the API and run the consumer as a separate worker process/container so FFmpeg CPU work does not compete with request handling. For the deployed NestJS 11 stack, use the 11.x integration line; `@nestjs/bullmq@11.0.5` includes BullMQ 6 support. [NestJS BullMQ integration](https://github.com/nestjs/bull)

## `bullmq`

BullMQ stores jobs in Redis and can distribute producers and workers across processes. Configure retries/backoff and ensure the video-processing job is idempotent: repeated attempts should write the same video metadata/thumbnail result rather than expose partial outputs. [BullMQ documentation](https://docs.bullmq.io/)

## `ioredis`

NestJS's BullMQ setup documents `ioredis` as the Redis client dependency. Keep Redis host configuration on the Docker Compose service name and load connection settings from the existing namespaced configuration pattern. BullMQ 6 also supports Redis-client adapters; pin this dependency to the compatible 5.x line until the worker package versions are integrated and verified. [ioredis documentation](https://github.com/redis/ioredis)

## `ffmpeg`

Install the FFmpeg tools in the worker image and pin the binary build there. Use `ffprobe`'s machine-readable output to extract container and stream duration/metadata; invoke `ffmpeg` to select and scale one representative frame into a thumbnail. Do not perform long-running processing in the API process. [FFprobe documentation](https://ffmpeg.org/ffprobe.html) · [FFmpeg thumbnail filters](https://ffmpeg.org/ffmpeg-filters.html)
