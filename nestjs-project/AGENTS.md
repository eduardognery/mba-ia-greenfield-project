# AGENTS.md

## Environment Startup Verification

**Default behavior:** starting the environment means starting **only infrastructure services** (database, mail, etc.) — **never** start the NestJS application server unless the user explicitly asks to run/serve the project (e.g., "rode o projeto", "suba o servidor", "run the app").

After starting infrastructure, always confirm the containers are up before proceeding:

```bash
docker compose ps   # all services must show status "running"
```

Then verify each infrastructure service is actually ready to accept connections — not just running:

- **PostgreSQL:** `docker compose exec db pg_isready -U streamtube` — expect `accepting connections`

Only start the NestJS dev server (`npm run start:dev`) when the user **explicitly** asks to run the application — never as part of "start the environment".

## Development Environment

This project runs inside Docker. Always use the container for development:

```bash
# Start containers
docker compose up -d

# Install dependencies (first time only)
docker compose exec nestjs-api npm install

# Run migrations
docker compose exec nestjs-api npm run migration:run

# Run the dev server (watch mode)
docker compose exec nestjs-api npm run start:dev
```

Services:
- `nestjs-api` — NestJS API, port `3000`
- `db` — PostgreSQL 17, port `5432`, database/user/password `streamtube`
- `mailpit` — SMTP port `1025`, UI port `8025`
- `redis` — BullMQ backend, port `6379` inside the Compose network
- `minio` — S3-compatible object storage, API port `9000`, console port `9001`
- `video-worker` — separate NestJS process with FFmpeg/ffprobe; no published port

All verification and teardown commands run on the **host machine**:

```bash
# Verify NestJS is running (expect 200 + "Hello World!")
curl http://localhost:3000

# Verify PostgreSQL is ready (runs inside the db container)
docker compose exec db pg_isready -U streamtube

# Check container logs
docker compose logs nestjs-api
docker compose logs db

# Tear down the entire environment
docker compose down
```

## Commands

**Strict rule:** every `npm`, `npx`, `node`, `tsc`, and test command runs **inside the container**, never on the host. Running on the host causes env-var divergence (`DB_HOST` resolves to `localhost` instead of the Compose service), uses a different Node version, and produces results that do not reflect what runs in CI/prod.

### Container-only commands (always prefix with `docker compose exec nestjs-api`)

```bash
npm run start:dev                        # Dev server with hot-reload
npm run build                            # Compile to dist/
npm run start:prod                       # Run compiled build

npm test                                 # Unit tests
npm run test:watch                       # Unit tests in watch mode
npm run test:cov                         # Coverage report
npm run test:e2e                         # End-to-end tests (always with --runInBand)

npx tsc --noEmit                         # Type-check (required before declaring a task done)
npm run lint                             # ESLint with auto-fix
npm run format                           # Prettier formatting
```

### Host-only commands (Docker / connectivity probes)

```bash
docker compose ps
docker compose logs nestjs-api
docker compose exec db pg_isready -U streamtube
curl http://localhost:3000
```

### Test execution

Integration and e2e suites share a single test database. They **must** be run with `--runInBand`:

```bash
docker compose exec nestjs-api npm test -- --runInBand
docker compose exec nestjs-api npm run test:e2e   # already configured
```

The real FFmpeg processor unit cases require `/usr/bin/ffmpeg` and `/usr/bin/ffprobe`; run the full unit/integration suite in `video-worker` when those cases are included:

```bash
docker compose exec video-worker npm test -- --runInBand
```

Parallel execution causes FK violations, deadlocks, and cross-suite contamination because suites truncate or seed shared tables concurrently.

During active development, run only the tests related to the file being changed (`npm test -- path/to/file.spec.ts`). Before declaring a task done, run the full suite — see the global `AGENTS.md` → "Definition of Done (Technical)".

## Long-running Processes

Commands that never exit (dev server, watch modes) must be run in background in the Bash tool — otherwise the agent blocks indefinitely waiting for the process to return.

This applies to: `start:dev`, `start:prod`, `test:watch`, and any other persistent process.

## Test Type Selection

Choose the suffix by what the test really does, not by where the code under test lives. The suffix is a contract that drives Jest config (`testRegex`, parallelism), CI steps, and reader expectations.

| Suffix                  | Purpose                                                              | DB / external I/O | Location                     |
|-------------------------|----------------------------------------------------------------------|-------------------|------------------------------|
| `*.spec.ts`             | **Unit** — pure logic, all collaborators mocked                      | Forbidden         | Next to the source file      |
| `*.integration-spec.ts` | **Integration** — exercises real DB, real repositories, real modules | Required          | Next to the source file      |
| `*.e2e-spec.ts`         | **End-to-end** — full HTTP cycle via `supertest`                     | Required          | `nestjs-project/test/`       |

A test that constructs a `TypeOrmModule.forRoot`, opens a connection, or hits the `db` service **must** be `*.integration-spec.ts`, never `*.spec.ts`. A test that boots the full Nest application and makes HTTP calls **must** be `*.e2e-spec.ts`.

Conventions for **how to write** each kind of test (mocking patterns, AAA structure, override strategies for global guards, etc.) live in `.agents/rules/nestjs-testing.md` and load when you edit a test file.

## Jest Configuration

These settings are required in `package.json` (jest config) and `test/jest-e2e.json` for the project's tests to work correctly:

- `setupFiles: ["dotenv/config"]` — without this, `.env` is not loaded inside the Jest process. `DB_HOST`, `JWT_SECRET`, etc. fall back to undefined or to the host's `localhost`, breaking container-to-container DNS.
- `testRegex: '.*\\.(spec|integration-spec)\\.ts$'` — covers both unit (`*.spec.ts`) and integration (`*.integration-spec.ts`) suffixes.

Do not add new test-file suffixes; if a new test type is needed, update the regex deliberately.

## Environment File Conventions

`.env` is parsed by both Docker Compose and `dotenv` — values containing shell-special characters (`<`, `>`, `|`, `&`, spaces) **must be quoted** or rewritten:

```dotenv
# Wrong — the unquoted angle brackets are shell redirection syntax and break parsing
MAIL_FROM=StreamTube <noreply@streamtube.local>

# Right — quote the value
MAIL_FROM="StreamTube <noreply@streamtube.local>"
```

Whenever possible, prefer storing only the bare address in `.env` and composing display names in code (e.g., in `mail.config.ts`) so the file stays shell-safe.

## Build Assets

`tsc` (and therefore `nest build`) only emits compiled `.ts` files to `dist/`. Any non-TypeScript runtime asset — Handlebars templates (`.hbs`), JSON fixtures, static config files, etc. — must be declared in `nest-cli.json` under `compilerOptions.assets` (with `watchAssets: true` for dev). Without that, the file exists in `src/` but is missing in `dist/` and runtime fails only after build.

## Architecture

NestJS with standard module structure. Source lives in `src/`, compiled output in `dist/`.

- Each domain feature gets its own module (e.g., `UsersModule`, `VideosModule`) registered in `AppModule`
- Controllers handle HTTP routing; Services hold business logic; both are scoped to their module

## Code Conventions

- **TypeScript:** `nodenext` module resolution, `ES2023` target, `strictNullChecks` on, `noImplicitAny` off
- **Decorators:** `emitDecoratorMetadata` + `experimentalDecorators` enabled — required for NestJS DI
- **Prettier:** single quotes, trailing commas everywhere
- **ESLint:** `no-explicit-any` allowed; `no-floating-promises` and `no-unsafe-argument` are warnings

## REST Conventions

This is a RESTful API. All endpoints must follow standard REST conventions — correct HTTP methods, proper status codes, plural resource nouns, and consistent URL structure. Details are enforced via rules on controller files.

## Phase 03 - Video Upload and Processing

The video feature is implemented by `VideosModule` and the separate `WorkerModule` (`src/worker/worker.module.ts`). Videos belong to a channel through `videos.channel_id`; request authorization resolves the authenticated user's channel.

### API contracts and authentication

| Method and route | Authentication | Behavior |
|---|---|---|
| `POST /videos` | JWT | Creates a draft and starts a multipart upload; returns the video ID, upload ID, part size/count, and expiry. |
| `POST /videos/{videoId}/upload-parts` | JWT + channel owner | Returns short-lived signed S3 URLs for requested parts. |
| `POST /videos/{videoId}/complete-upload` | JWT + channel owner | Completes multipart upload and records processing work in the transactional outbox. |
| `POST /videos/{videoId}/retry-processing` | JWT + channel owner | Requeues a failed video if the original object still exists. |
| `GET /videos/{videoId}/playback-url` | Public | Returns a short-lived playback URL for a ready video. |
| `GET /videos/{videoId}/download-url` | Public | Returns a short-lived URL with attachment disposition for a ready video. |

Playback and download routes do not return video bytes. Clients request byte ranges from the signed object URL; storage serves `206 Partial Content` for supported ranges. Non-ready or unknown video IDs return `404 VIDEO_NOT_FOUND`. Storage signing errors return `503 STORAGE_UNAVAILABLE`.

### Upload and processing behavior

- Maximum upload size is 10 GiB; multipart chunks are 64 MiB. Individual upload-part URLs expire after 5 minutes and incomplete uploads expire after 24 hours.
- Video bytes travel directly between the client and S3-compatible storage; the API does not proxy the large upload.
- The persisted status flow is `draft` → `uploading` → `uploaded` → `queued` → `processing` → `ready`; exhausted worker attempts transition to `failed`. Owners may request a retry for a failed video with a retained source object.
- The API writes a video-processing outbox record with the status change. An outbox publisher dispatches BullMQ jobs to Redis; the `video-worker` process uses FFmpeg/ffprobe to extract duration and media metadata, generate a thumbnail, and persist the result.

### Storage and worker configuration

- `STORAGE_ENDPOINT` is the S3 endpoint reachable from containers (local default `http://minio:9000`).
- `STORAGE_PUBLIC_ENDPOINT` is the origin embedded into signed URLs and must be reachable by browsers/clients. Its local default is `http://localhost:9000`; deployments must set the externally reachable host/domain. Never replace the internal `STORAGE_ENDPOINT` with the public hostname for container-to-container calls.
- `REDIS_HOST=redis` is the Compose service hostname. Worker settings include `VIDEO_WORKER_CONCURRENCY`, `VIDEO_PROCESSING_TIMEOUT_MS`, `VIDEO_PROCESSING_LOCK_DURATION_MS`, `FFMPEG_PATH`, and `FFPROBE_PATH`.
- The worker starts with `npm run start:worker`; Docker Compose builds it from `Dockerfile.worker`, which installs FFmpeg.
