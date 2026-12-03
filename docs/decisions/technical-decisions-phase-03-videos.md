---
scope_type: phase
related_phases: [3]
covers_capabilities:
  - "Serviço de armazenamento de arquivos (vídeos e thumbnails)"
  - "Serviço de processamento em segundo plano (filas)"
  - "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance"
  - "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload"
  - "Processamento automático do vídeo após upload (extração de duração e metadados)"
  - "Geração automática de thumbnail a partir de um frame do vídeo"
  - "URL única por vídeo, sem conflito com outros vídeos"
  - "Reprodução via streaming (sem necessidade de download completo)"
  - "Download do vídeo pelo usuário"
status: decided
date: 2026-11-29
scope_description: "Decisões técnicas de armazenamento, upload, processamento assíncrono e entrega de vídeos na API NestJS; sem alterações no frontend."
---

# Technical Decisions — Phase 03: Videos (Backend)

_Subprojects in scope:_

- `nestjs-project/` — Backend API, persistence, storage integration, and background processing decisions for Phase 03.
- `next-frontend/` — Frontend implementation is explicitly out of scope. TD-02 and TD-06 describe API/storage contracts a future client will consume; they do not authorize frontend changes in this phase slice.

_Slice boundary:_ This is the backend slice of Phase 03. It does not plan screens, client upload state, or frontend code. The cross-layer consequences in TD-02 and TD-06 are recorded so the API can expose a usable contract later.

---

## TD-01: Object Storage Provider and Compatibility Target

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** The API and video worker need durable storage for large originals and generated thumbnails. The architecture already identifies object storage and names S3 or MinIO, while the backend currently has no object-storage client or service configured. The choice affects deployment, local development, and whether API and worker can share the same storage integration.

**Options:**

### Option A: Amazon S3 in every environment
- Use S3 buckets for development, staging, and production through the AWS SDK. Local development requires AWS credentials and a real or isolated AWS account.
- **Pros:** Production-equivalent behavior in every environment; managed durability and scaling; no compatibility gaps with the primary provider.
- **Cons:** Cloud access and credentials become prerequisites for local development; development uploads can incur cost and pollute shared buckets without careful isolation.

### Option B: S3-compatible object storage, MinIO locally and a managed S3 service in deployed environments
- Keep the application integration on the S3 API, use MinIO as the local Compose service, and configure the production endpoint/provider separately. Validate required operations against both implementations.
- **Pros:** Local development remains self-contained; the S3 API keeps one backend integration; managed storage can be selected for deployment without changing video-domain behavior.
- **Cons:** S3 compatibility is not identical across providers; configuration and integration tests must cover endpoint, signing, CORS, and multipart differences. MinIO still adds a local service to operate.

### Option C: Local filesystem storage behind an application interface
- Store originals and thumbnails on a mounted volume and access them through a storage abstraction. Production would need shared persistent disks or a later migration to object storage.
- **Pros:** Fewest services for initial development; easy to inspect files locally; no object-storage account or protocol setup.
- **Cons:** Does not match the architecture's object-storage boundary; scaling API/worker replicas and serving large media becomes operationally difficult; local disk is a poor durable store for published videos.

**Recommendation:** **Option B (S3-compatible, MinIO locally)** — it preserves the planned object-storage architecture, supports a self-contained Docker development environment, and keeps the API integration aligned with a mature S3 API while leaving the production provider configurable.

**Decision:** B (S3-compatible storage; MinIO locally)
**Libraries:** `@aws-sdk/client-s3`

---

## TD-02: Large-File Upload Path and Resumability

**Scope:** Cross-layer

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** A 10GB upload routed through the NestJS API consumes API bandwidth and ties up request handling for a long transfer. The user requested no frontend changes in this slice, but the selected path determines the API contract that a future uploader must call. This decision is limited to the backend's upload protocol and storage handoff; it does not specify a UI or client implementation.

**Options:**

### Option A: Stream the request through NestJS into object storage
- The client sends the file to the API, which streams bytes to object storage without buffering the whole file in memory. The API remains on the data path for the entire upload.
- **Pros:** One API origin and one authorization boundary; storage credentials and multipart details remain server-side; straightforward to adapt to the existing REST API.
- **Cons:** API bandwidth and connection capacity scale with every uploaded byte; a failed connection generally requires restarting unless resumability is added separately; reverse-proxy timeouts and body limits become critical for 10GB requests.

### Option B: API-orchestrated multipart upload directly to object storage
- The API creates the draft and multipart upload, issues short-lived part URLs, and finalizes or aborts the upload after validating completion. File parts travel from the future client directly to storage, allowing retries of individual parts.
- **Pros:** Keeps large bytes off the API data path; supports parallel and retryable parts for unreliable connections; storage does not need permanent public write access because the API scopes temporary credentials to an object and operation.
- **Cons:** Requires a multi-step API contract and storage CORS configuration for browser clients; the API must validate ownership, part completion, expiration, and abandoned-upload cleanup; storage-provider behavior must be tested for multipart and signing compatibility.

### Option C: tus resumable upload protocol with a dedicated upload server
- Expose a tus endpoint that tracks offsets and resumes partial uploads, with an upload server or adapter persisting data to object storage. The API associates the upload resource with the draft video.
- **Pros:** Standardized resumability semantics; client can resume without coordinating storage multipart part numbers; upload protocol is provider-independent.
- **Cons:** Adds and operates a separate upload component or substantial protocol implementation; data still passes through that component; introduces a new protocol and dependency without an existing tus requirement in the project.

**Recommendation:** **Option B (API-orchestrated multipart to object storage)** — it best addresses the explicit 10GB and failure-resume requirements while avoiding the API becoming a bandwidth proxy. The future frontend will need to follow the API's initiate, upload-parts, and complete contract, but frontend work is outside this slice.

**Decision:** B (API-orchestrated multipart upload directly to object storage)
**Libraries:** `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`

---

## TD-03: Background Queue Backend

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** Video metadata extraction and thumbnail generation must run outside the upload request and survive API or worker restarts. The project plan calls for a queue, but the current Compose stack contains only the API, PostgreSQL, and Mailpit. The queue choice therefore selects both the NestJS integration and an additional runtime dependency or database responsibility.

**Options:**

### Option A: BullMQ backed by Redis
- Use the NestJS BullMQ integration for producers and workers, with Redis storing queue state. Run the video consumer as a separate worker process so FFmpeg work is isolated from API request handling.
- **Pros:** NestJS documents a first-party integration; durable jobs can resume after process restarts; supports separate producers and consumers, retry policies, and worker concurrency controls suited to long media jobs.
- **Cons:** Adds Redis and BullMQ packages to the stack; Redis must be operated and monitored; application state now spans PostgreSQL and Redis.

### Option B: BullMQ with its PostgreSQL backend
- Use BullMQ's pluggable PostgreSQL backend rather than adding Redis. Queue state and video metadata use the existing PostgreSQL service, while the NestJS queue integration remains BullMQ.
- **Pros:** Avoids introducing a separate Redis service; uses an already-required database; retains BullMQ's job and worker model.
- **Cons:** The PostgreSQL backend is a distinct integration path that must be checked against the installed BullMQ/NestJS versions; queue workload shares database resources with application persistence and may need isolation as throughput grows.

### Option C: RabbitMQ with a NestJS AMQP integration
- Publish video-processing messages to RabbitMQ and consume them from a separate worker. Queue durability, acknowledgement, dead-lettering, and retries are configured through broker topology.
- **Pros:** Mature broker with explicit routing and acknowledgement semantics; decouples the job broker from application persistence; useful when the system grows into multiple message-driven services.
- **Cons:** Adds a broker and integration dependency; more topology and operational configuration than a single video-processing queue currently justifies; job lifecycle and retry behavior require more application-level design.

**Recommendation:** **Option A (BullMQ + Redis)** — the NestJS stack is already established, and the official NestJS queues guidance supports BullMQ as its actively developed queue integration. A separate Redis service is an explicit cost, but it gives the video worker durable queue state and resource isolation without coupling heavy processing jobs to PostgreSQL.

**Decision:** A (BullMQ backed by Redis)
**Libraries:** `@nestjs/bullmq`, `bullmq`, `ioredis`

---

## TD-04: Video Worker Isolation and Media Processing Tools

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** FFmpeg work can consume substantial CPU and memory and can block Node.js event-loop work if run in the API process. The architecture already identifies a separate Video Worker container; this decision defines whether to preserve that boundary and which media-processing approach the worker should standardize on. The job must read the completed source from object storage, extract duration and stream/container metadata, create a thumbnail, store outputs, and report completion to the API's persistence layer.

**Options:**

### Option A: Run processing inside the API process
- The NestJS API handles queue jobs in the same process and invokes FFmpeg/ffprobe as child processes. Upload requests and processing share the same deployment unit and resource limits.
- **Pros:** Simplest deployment with one application image and process; direct access to NestJS providers and existing database configuration; fewer containers to configure.
- **Cons:** CPU and memory spikes compete with API traffic; crashes or scaling decisions couple request serving to processing; contradicts the architecture's separate Video Worker container.

### Option B: Separate NestJS worker container using FFmpeg and ffprobe CLI
- Build a worker entry point/image with the FFmpeg tools installed and connect it to the same queue, database, and object storage as the API. Use `ffprobe` machine-readable output for duration and media metadata, then `ffmpeg` to extract a selected frame and write the thumbnail to object storage.
- **Pros:** Isolates CPU/memory usage and allows worker replicas to scale independently; matches the architecture diagram; uses the upstream FFmpeg tools directly, avoiding an extra media abstraction layer.
- **Cons:** Requires a worker image and deployment configuration; the tools' codecs/build options must be pinned and verified; long-running jobs need explicit concurrency, timeouts, and retry handling.

### Option C: Managed transcoding service
- Submit source objects to a cloud video-processing service that extracts metadata and creates thumbnails, then consume its completion events in the API.
- **Pros:** Provider manages compute scaling and media-processing infrastructure; can grow into transcoding profiles and multiple output formats without operating FFmpeg workers.
- **Cons:** Adds vendor lock-in and service-specific job/event contracts; increases cloud cost and local-development complexity; broader transcoding capabilities exceed the current phase's metadata-and-thumbnail requirement.

**Recommendation:** **Option B (separate worker container with FFmpeg/ffprobe CLI)** — it honors the existing architecture and isolates CPU-heavy work while meeting the current outputs with the upstream tools. Keep job processing repeat-safe so a retry can replace or reuse the same thumbnail and metadata for a video.

**Decision:** B (Separate NestJS worker container using FFmpeg and ffprobe CLI)
**Libraries:** `ffmpeg`

---

## TD-05: Stable Unique Video URL Identifier

**Scope:** Backend

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** Each video needs a stable URL that does not collide with another video and remains independent of a mutable title. A unique database constraint must be the final collision guard regardless of identifier format. This concerns the API resource identifier, not the temporary signed URL used to deliver media bytes.

**Options:**

### Option A: Opaque UUID in the public route
- Generate an immutable UUID for each video and use it in a route such as `/videos/{videoId}`. Add a unique database constraint to prevent duplicate identifiers.
- **Pros:** Stable when titles change; collision probability is negligible and the database constraint guarantees stored uniqueness; does not expose sequential record counts.
- **Cons:** URLs are not human-readable; opaque IDs provide no authorization by themselves and must still pass the API's access policy.

### Option B: Human-readable slug with a uniqueness suffix
- Derive a slug from the video title and append a generated suffix when necessary. Persist the slug under a unique constraint and retain it as the canonical route identifier.
- **Pros:** Readable and descriptive when shared; can support search-friendly URLs; title context is visible in links.
- **Cons:** Requires collision detection and suffix retry logic; title edits need redirect or alias policy; exposes title text and adds URL normalization rules.

### Option C: Sequential database identifier
- Expose the database's generated numeric primary key directly in the route. Database uniqueness guarantees that each route maps to one video.
- **Pros:** Simple and efficient; uniqueness is built into the primary key; no extra identifier generation or index is needed.
- **Cons:** Reveals upload volume and creation order; predictable identifiers make enumeration easier; changing the primary-key strategy later affects every route.

**Recommendation:** **Option A (opaque UUID)** — it keeps video URLs stable across metadata edits and avoids exposing sequence information. A unique database constraint remains the authoritative collision check; authorization must remain separate from identifier secrecy.

**Decision:** A (Opaque UUID in the public route)

---

## TD-06: Playback and Download Byte Delivery

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** The architecture specifies that viewers stream from object storage, while the API remains responsible for access policy and stable video URLs. A 10GB file must support efficient playback and explicit downloads without routing all bytes through NestJS. This defines the backend delivery contract only; no frontend player or download UI is in scope.

**Options:**

### Option A: Public object URLs
- Store published media under publicly readable object keys and return a stable object URL from the API. The storage provider serves media bytes directly to the viewer.
- **Pros:** Minimal runtime work on the API; naturally scales with the storage provider; no per-request signing step.
- **Cons:** Anyone holding or discovering the object URL can access the media; access revocation and future visibility rules are difficult; random keys reduce guessing but do not provide authorization.

### Option B: Short-lived signed object URLs with byte-range delivery
- The API authorizes access and returns a time-limited signed URL to the object. The viewer fetches bytes directly from storage and sends HTTP `Range` requests when seeking or resuming; the storage response must honor a satisfiable range with `206 Partial Content` and a `Content-Range` header.
- **Pros:** Keeps media bytes off the API; preserves private storage and API-controlled authorization; object storage can serve byte ranges for streaming without downloading the entire file; download disposition can be set on the signed response.
- **Cons:** URLs are bearer credentials until expiration; expiration must accommodate playback and downloads; browser CORS, content disposition, and provider range behavior must be configured and verified.

### Option C: API proxy for playback and download
- The API authorizes every request and proxies object bytes, including Range requests, to the caller. The API controls response headers and can revoke access immediately.
- **Pros:** Single public origin and centralized authorization; hides storage URLs and provider details; API can set content type and download disposition consistently.
- **Cons:** All media bandwidth and open connections consume API capacity; proxying 10GB objects increases operating cost and risks undermining the stated performance requirement; Range support adds implementation responsibility.

**Recommendation:** **Option B (short-lived signed URLs with byte ranges)** — it follows the existing architecture's direct-to-object-storage streaming path, keeps large byte transfers outside the API, and allows the backend to authorize access before issuing a temporary URL. The delivery endpoint should preserve range semantics (`206 Partial Content`, `Content-Range`, and `Accept-Ranges`) for playback and resumable downloads.

**Decision:** B (Short-lived signed object URLs with byte-range delivery)
**Libraries:** `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`

---

## TD-07: Video Processing Status Lifecycle and Failure Recovery

**Scope:** Backend

**Capability:** Transversal — covers: "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload", "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** The API creates a video draft before a large upload finishes, and asynchronous processing can fail after the source has been stored. Persisted status must let the API distinguish incomplete upload, queued work, active processing, successful processing, and recoverable failure. The transition policy also determines what the user can retry and how queue retries avoid marking a video ready with partial outputs.

**Options:**

### Option A: Persisted state machine with retryable failure
- Persist explicit states `draft` → `uploading` → `uploaded` → `queued` → `processing` → `ready`, with `failed` for exhausted processing attempts. Success records metadata/thumbnail references before moving to `ready`; an authorized retry returns `failed` to `queued` and reuses the retained original object.
- **Pros:** Makes upload and processing progress observable; preserves recoverability without forcing a re-upload; separates queue retry attempts from the user-visible terminal state; partial outputs can remain unpublished until the ready transition.
- **Cons:** Requires defined legal transitions and consistency between database and queue; recovery from a crash between upload completion, DB update, and enqueue needs an explicit reconciliation or outbox approach.

### Option B: Minimal draft/ready states with automatic retry only
- Keep the public video status as `draft` until processing succeeds, retry failed jobs automatically, and leave exhausted jobs for operator intervention. Do not expose a distinct failed state or user-triggered retry.
- **Pros:** Smallest status model and fewer transitions; avoids exposing transient processing failures to clients; simpler initial API contract.
- **Cons:** A draft does not explain whether upload is in progress, processing, or permanently failed; users cannot self-serve recovery; operations need separate queue inspection to identify stuck videos.

### Option C: Terminal failure with re-upload required
- Mark the video failed after the first processing error and require a new video draft and full upload to try again.
- **Pros:** Simple failure semantics; each attempt has a fresh source and processing history; avoids reusing partial output state.
- **Cons:** A transient FFmpeg or worker failure forces another transfer of a file up to 10GB; wastes bandwidth and storage; compounds the impact of recoverable processing errors.

**Recommendation:** **Option A (persisted state machine with retryable failure)** — it makes asynchronous work visible and preserves the uploaded original so processing can be retried without another 10GB transfer. The implementation should validate transitions, make the worker idempotent, store a safe failure reason/attempt history, and reconcile the database/queue boundary so a crash cannot silently strand an uploaded draft.

**Decision:** A (Persisted state machine with retryable failure)

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|---------------|--------|
| TD-01 | Backend | Object storage provider and compatibility target | S3-compatible; MinIO locally | B |
| TD-02 | Cross-layer | Large-file upload path and resumability | API-orchestrated multipart to object storage | B |
| TD-03 | Backend | Background queue backend | BullMQ + Redis | A |
| TD-04 | Backend | Worker isolation and media processing tools | Separate worker container using FFmpeg/ffprobe | B |
| TD-05 | Backend | Stable unique video URL identifier | Opaque UUID with database uniqueness constraint | A |
| TD-06 | Cross-layer | Playback and download byte delivery | Short-lived signed URLs with byte-range support | B |
| TD-07 | Backend | Processing status lifecycle and failure recovery | Persisted state machine with retryable failure | A |

## Research References

- [AWS S3 multipart upload overview](https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html) — multipart parts, completion, checksums, and upload lifecycle.
- [AWS S3 presigned URLs](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html) — temporary scoped access to upload and download objects.
- [MinIO AIStor S3 API compatibility](https://docs.min.io/aistor/developers/s3-api-compatibility/) — supported S3 operations, including multipart upload; confirm exact compatibility for the chosen MinIO distribution.
- [NestJS queues documentation](https://docs.nestjs.com/techniques/queues) — current NestJS BullMQ integration, Redis requirement, and PostgreSQL backend option.
- [BullMQ retry guidance](https://docs.bullmq.io/guide/retrying-failing-jobs) and [idempotent jobs](https://docs.bullmq.io/patterns/idempotent-jobs) — worker retry and repeat-safe processing considerations.
- [FFprobe documentation](https://ffmpeg.org/ffprobe.html) and [FFmpeg documentation](https://ffmpeg.org/ffmpeg.html) — official media metadata probing and processing references.
- [S3 GetObject API](https://docs.aws.amazon.com/AmazonS3/latest/API/API_GetObject.html) — byte-range retrieval used for streaming and seeking.
- [HTTP Semantics (RFC 9110)](https://www.rfc-editor.org/rfc/rfc9110.html) — range requests and `206 Partial Content` response semantics.
- [NestJS queues documentation](https://docs.nestjs.com/techniques/queues) — separate processors, including process isolation for blocking jobs.
- [FFmpeg filters documentation](https://ffmpeg.org/ffmpeg-filters.html) — frame selection and scaling filters for thumbnail generation.

_Version note:_ `nestjs-project/package.json` currently declares NestJS 11, TypeORM 0.3, and PostgreSQL driver `pg` 8.20. It does not declare an object-storage SDK, BullMQ, Redis client, or FFmpeg wrapper; no installed package version is being asserted for those options. Context7's JavaScript SDK v3 and FFmpeg references were consulted for multipart upload, presigned access, metadata, and thumbnail capabilities. NestJS's current official queues documentation was used for BullMQ and its PostgreSQL backend; the BullMQ Context7 result included Elixir material, so it was not used as evidence for NestJS/TypeScript APIs. Resolve exact package versions and provider behavior after the pending options are chosen.
