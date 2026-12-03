---
kind: phase
name: phase-03-videos
test_specs_aware: true
sources_mtime:
  docs/project-plan.md: "2026-11-28T18:55:37.7561928Z"
  docs/phases/phase-03-videos/context.md: "2026-11-30T13:46:29.6679934Z"
  docs/phases/phase-03-videos/library-refs.md: "2026-11-29T21:52:49.3724156Z"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-11-29T21:54:49.7320299Z"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-11-29T20:37:53.0068262Z"
  docs/phases/phase-01-configuracao-base/context.md: "2026-11-29T20:37:53.0314748Z"
  docs/phases/phase-02-auth/context.md: "2026-11-29T20:37:53.1247739Z"
  docs/phases/phase-02-auth-frontend/context.md: "2026-11-29T20:37:53.0632337Z"
  .agents/skills/testing-guide-nestjs-project/SKILL.md: "2026-11-15T16:52:52.2023693Z"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Implementar no `nestjs-project/` o armazenamento S3 compatível e o upload multipart retomável de vídeos de até 10GB, o processamento assíncrono isolado para extrair metadados e gerar thumbnails, e a entrega autorizada para streaming e download por URLs únicas.

---

## Step Implementations

### SI-03.1 — Preparar infraestrutura de mídia

**Description:** Disponibilizar Redis, MinIO e a imagem isolada do worker para suportar fila durável, armazenamento local e processamento FFmpeg.

**Technical actions:**

1. Adicionar serviços Redis e MinIO ao `nestjs-project/compose.yaml`, com volumes persistentes, healthchecks e nomes de serviço usados pelos containers (per `phase-03-videos/TD-01`, `phase-03-videos/TD-03`).
2. Criar o serviço/container do worker NestJS com FFmpeg/ffprobe instalados e acesso à rede Compose, sem executar processamento no container da API (per `phase-03-videos/TD-04`).
3. Documentar variáveis de ambiente de storage, Redis e worker em `.env.example`, usando nomes de serviço Compose como hosts.

**Tests:** _(empty — Infra)_

**Dependencies:** none

**Acceptance criteria:**

- `docker compose ps` mostra `db`, `redis`, `minio`, `nestjs-api` e `video-worker` como serviços configurados e aptos após inicialização.
- O container `video-worker` executa `ffmpeg -version` e `ffprobe -version` com sucesso.
- Configuração de conexão entre containers aponta para os serviços Compose, não para `localhost`.

---

### SI-03.2 — Configurar storage e fila de processamento

**Description:** Integrar os SDKs S3 e BullMQ aos módulos NestJS e validar as configurações no startup.

**Technical actions:**

1. Adicionar `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`, `@nestjs/bullmq`, `bullmq` e `ioredis` nas versões cobertas por `library-refs.md` (per `phase-03-videos/TD-01`, `phase-03-videos/TD-02`, `phase-03-videos/TD-03`, `phase-03-videos/TD-06`).
2. Criar configurações namespaced com `registerAs()` para storage e fila, injetadas via `ConfigType` e validadas pelo Joi existente; usar o host Compose em `STORAGE_ENDPOINT` para tráfego interno e `STORAGE_PUBLIC_ENDPOINT` para os hosts incluídos nas URLs assinadas.
3. Criar `StorageModule` e registrar BullMQ com configuração assíncrona no módulo de vídeos, preservando módulos de domínio separados.
4. Registrar os novos módulos no `AppModule` e criar configuração de bootstrap própria para o processo worker.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| Storage config | Unit: defaults and env mapping | `src/config/storage.config.spec.ts` |
| Queue config | Unit: Redis host and connection options | `src/config/queue.config.spec.ts` |
| Storage/Videos modules | Unit: Nest module compilation | `src/videos/videos.module.spec.ts` |

**Dependencies:** SI-03.1 — infrastructure services and worker runtime must exist.

**Acceptance criteria:**

- API and worker start with valid environment configuration and connect using Compose service names.
- Missing or malformed required storage/Redis configuration causes startup validation to fail with the variable identified.
- Storage and queue providers can be resolved from their owning NestJS modules.

---

### SI-03.3 — Persistir vídeos e solicitações de processamento

**Description:** Persistir o estado do vídeo e um outbox transacional para que uploads concluídos não sejam perdidos entre o banco e a fila.

**Technical actions:**

1. Criar `Video` com os campos, enum de estados e constraints descritos em `### Data Model`.
2. Criar `VideoProcessingOutbox` e relação com `Video`, incluindo unicidade por vídeo e índice parcial de itens não publicados.
3. Criar migration TypeORM para as tabelas, chaves estrangeiras, índices e valores iniciais dos estados; não habilitar `synchronize`.
4. Implementar repositórios/serviço de transição que valide `draft → uploading → uploaded → queued → processing → ready`, além de `failed → queued`, em transação (per `phase-03-videos/TD-05`, `phase-03-videos/TD-07`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| Video entity | Integration: UUID, enum, relations and indexes | `src/videos/entities/video.entity.integration-spec.ts` |
| Processing outbox | Integration: unique video and unpublished lookup | `src/videos/entities/video-processing-outbox.entity.integration-spec.ts` |
| Video state transitions | Unit: allowed and rejected transitions | `src/videos/videos.service.spec.ts` |

**Dependencies:** SI-03.2 — database and domain module wiring are available.

**Acceptance criteria:**

- A persisted video receives an opaque UUID and the unique constraint rejects a duplicate identifier.
- Invalid status transitions are rejected without changing persisted state.
- A video and its processing outbox record commit or roll back together.
- Outbox lookup returns unpublished records for reconciliation and omits published records.

---

### SI-03.4 — Orquestrar upload multipart para object storage

**Description:** Criar o draft e coordenar multipart upload diretamente ao storage, mantendo os bytes do vídeo fora do tráfego da API.

**Technical actions:**

1. Implementar serviço que gera object keys opacas, inicia multipart upload e persiste o `uploadId` no vídeo (per `phase-03-videos/TD-01`, `phase-03-videos/TD-02`, `phase-03-videos/TD-05`).
2. Gerar URLs pré-assinadas por número de parte com expiração limitada; validar partes únicas e faixa permitida sem encaminhar conteúdo pela API (per `phase-03-videos/TD-02`).
3. Finalizar multipart upload com manifesto ordenado de partes/ETags e registrar conclusão antes de inserir `video.processing.requested` no outbox na mesma transação (per `phase-03-videos/TD-07`).
4. Implementar cancelamento/limpeza de multipart expirado e idempotência para chamadas repetidas de finalização.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| Multipart orchestration | Unit: real S3 SDK with test endpoint/config | `src/videos/storage/video-storage.service.spec.ts` |
| Multipart object operations | Integration: local MinIO initiate, part signing and complete | `src/videos/storage/video-storage.integration-spec.ts` |
| Completion/outbox transaction | Integration: repeat completion and rollback | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.2 — storage client is configured; SI-03.3 — video and outbox persistence exist.

**Acceptance criteria:**

- A valid upload request creates a `Video` in `uploading` and returns `uploadId`, `partSize`, `partCount` and `expiresAt` without receiving file bytes.
- Requested valid parts return signed URLs; invalid, duplicate, or out-of-range part numbers are rejected.
- Completing a valid manifest moves the video to `queued` and creates one unpublished outbox event; retrying completion does not create duplicate work.
- Upload requests above 10GB are rejected before a multipart upload is created.

---

### SI-03.5 — Expor contratos autenticados de upload

**Description:** Expor endpoints REST para iniciar, continuar e finalizar uploads e solicitar retentativa, aplicando ownership e validação de entrada.

**Route:** POST /videos
**Test Specs:** see `nestjs-project/specs/video-upload.plan.md`

**Technical actions:**

1. Criar DTOs com `class-validator` e controller `VideosController` para `POST /videos`, `POST /videos/{videoId}/upload-parts`, `POST /videos/{videoId}/complete-upload` e `POST /videos/{videoId}/retry-processing`.
2. Integrar os handlers ao serviço multipart e ao serviço de transições sem mover lógica de domínio para o controller.
3. Aplicar autenticação às quatro rotas e ownership às operações por `videoId`, conforme `### Authorization Matrix`.
4. Mapear falhas para os códigos de `### Error Catalog` e documentar request/response no OpenAPI existente.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| OpenAPI contract | Integration: generated paths and response schemas | `src/openapi-export.integration-spec.ts` |

E2E dos endpoints de upload (autenticação, validação, ownership e respostas HTTP) é autorado externamente por `/plan-test-specs` no spec referenciado em `**Test Specs:**` e consumido JIT por `/implement`. `/plan-build` não emite linha E2E aqui.

**Dependencies:** SI-03.3 — video states and ownership persistence; SI-03.4 — multipart orchestration.

**Acceptance criteria:**

- `POST /videos` with valid metadata and size ≤10GB returns `201` with `id`, `status: uploading`, `uploadId`, `partSize`, `partCount` and `expiresAt`.
- `POST /videos/{videoId}/upload-parts` returns signed URLs for requested parts and rejects a non-owner with `403 VIDEO_FORBIDDEN`.
- `POST /videos/{videoId}/complete-upload` returns `202` with `status: queued`; invalid manifests return `422 UPLOAD_INCOMPLETE`.
- `POST /videos/{videoId}/retry-processing` queues only a failed video owned by the caller; other states return `409 VIDEO_NOT_RETRYABLE`.
- Anonymous requests return `401`; unknown IDs return `404 VIDEO_NOT_FOUND`.

---

### SI-03.6 — Processar vídeos em worker isolado

**Description:** Publicar jobs do outbox no BullMQ e executar extração de metadados e thumbnail no worker separado, com retries idempotentes.

**Technical actions:**

1. Implementar publisher/reconciler que envia `video.processing.requested` ao BullMQ e marca o outbox como publicado apenas após aceitação (per `phase-03-videos/TD-03`, `phase-03-videos/TD-07`).
2. Implementar processor no processo worker para baixar o objeto privado, executar `ffprobe` para duração/metadados e `ffmpeg` para gerar thumbnail, então armazenar os resultados (per `phase-03-videos/TD-01`, `phase-03-videos/TD-04`).
3. Atualizar estado para `processing` e depois `ready` apenas após persistir todos os metadados e thumbnail; falhas esgotadas registram razão segura e estado `failed` (per `phase-03-videos/TD-07`).
4. Configurar concorrência, timeout e backoff explícitos; garantir que reexecuções substituam ou reutilizem saídas sem duplicar resultados visíveis (per `phase-03-videos/TD-03`, `phase-03-videos/TD-04`).
5. Emitir/consumir `video.processing.completed` e `video.processing.failed` com entrega at-least-once e handlers idempotentes.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| Outbox publisher | Unit: queue acceptance, retry and idempotency | `src/videos/processing/video-processing-publisher.spec.ts` |
| Video processor | Unit: real ffprobe/ffmpeg with small fixture | `src/videos/processing/video-processor.spec.ts` |
| Processing persistence | Integration: ready/failed transitions and retry | `src/videos/processing/video-processing.integration-spec.ts` |
| Worker module | Unit: module compilation and provider wiring | `src/worker/worker.module.spec.ts` |

**Dependencies:** SI-03.1 — worker image and services; SI-03.2 — queue/storage providers; SI-03.3 — state/outbox persistence; SI-03.4 — completed upload object.

**Acceptance criteria:**

- Completing an upload eventually creates a BullMQ job even if the API crashes between database commit and publication.
- A valid video reaches `ready` only after duration, format/dimensions and thumbnail object key are persisted.
- A processing retry can reuse the retained original object and repeated delivery does not expose partial or duplicate outputs.
- Exhausted processing attempts set `failed` and a safe failure reason; an authorized retry returns the video to `queued`.

---

### SI-03.7 — Autorizar streaming e download por URL assinada

**Description:** Emitir URLs de curta duração para objetos prontos, com autorização antes da entrega direta ao storage e suporte a byte ranges.

**Route:** GET /videos/{videoId}/playback-url
**Test Specs:** see `nestjs-project/specs/video-delivery.plan.md`

**Technical actions:**

1. Implementar endpoints `GET /videos/{videoId}/playback-url` e `GET /videos/{videoId}/download-url` que assinam o objeto original privado somente quando o vídeo está `ready` (per `phase-03-videos/TD-06`).
2. Aplicar a política de acesso herdada e validar que a resposta de assinatura habilita `Accept-Ranges: bytes`; configurar CORS e `Content-Disposition` de download no storage.
3. Usar a configuração S3 compatível e limitar duração da URL; nunca transmitir o corpo do vídeo pelo NestJS (per `phase-03-videos/TD-01`, `phase-03-videos/TD-06`).
4. Mapear falhas de estado/armazenamento para os códigos definidos em `### Error Catalog`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| Signed media URL service | Unit: signing, expiration and disposition options | `src/videos/storage/video-delivery.service.spec.ts` |
| Signed object delivery | Integration: MinIO signed request and byte-range response | `src/videos/storage/video-delivery.integration-spec.ts` |

E2E dos endpoints de playback e download (autenticação, disponibilidade do vídeo e resposta com URL assinada) é autorado externamente por `/plan-test-specs` no spec referenciado em `**Test Specs:**` e consumido JIT por `/implement`. `/plan-build` não emite linha E2E aqui.

**Dependencies:** SI-03.2 — S3 client configuration; SI-03.3 — video ownership/readiness state; SI-03.6 — processed video and thumbnail metadata.

**Acceptance criteria:**

- `GET /videos/{videoId}/playback-url` for a ready video returns `200` with a short-lived signed `url`, `expiresAt` and `acceptRanges: bytes`.
- `GET /videos/{videoId}/download-url` returns a signed URL whose object response uses attachment disposition and supports byte-range requests with `206 Partial Content` and `Content-Range`.
- A non-ready or unknown video returns `404 VIDEO_NOT_FOUND`; storage signing failures return `503 STORAGE_UNAVAILABLE`.
- The API response contains a URL and metadata only; video bytes are served by object storage.

---

## Technical Specifications

### Data Model

#### Video

| Field | Type | Constraints |
|-------|------|-------------|
| id | uuid | PK, generated; public stable identifier |
| channel_id | uuid | FK to Channel; not null |
| status | enum | not null; `draft`, `uploading`, `uploaded`, `queued`, `processing`, `ready`, `failed` |
| original_object_key | varchar | not null; private object key |
| multipart_upload_id | varchar | nullable until multipart upload starts or completes |
| title | varchar | nullable in this phase; metadata management is out of scope |
| duration_seconds | numeric | nullable until processing succeeds |
| width | integer | nullable until processing succeeds |
| height | integer | nullable until processing succeeds |
| format | varchar | nullable until processing succeeds |
| thumbnail_object_key | varchar | nullable until processing succeeds |
| failure_reason | varchar | nullable; safe, non-sensitive user-facing summary |
| processing_attempts | integer | not null, default 0 |
| created_at | timestamptz | not null, default now() |
| updated_at | timestamptz | not null, default now() |

**Relations:** `Video` belongs to `Channel`; the channel is resolved from the authenticated user. `Video` has one logical processing job.
**Indexes:** unique on `id`; index on `(channel_id, created_at)`; index on `(status, updated_at)` for reconciliation.

#### VideoProcessingOutbox

| Field | Type | Constraints |
|-------|------|-------------|
| id | uuid | PK, generated |
| video_id | uuid | FK to Video; unique, not null |
| event_type | varchar | not null; `video.processing.requested` |
| payload | jsonb | not null; includes `videoId` and `objectKey` |
| published_at | timestamptz | nullable until accepted by queue |
| created_at | timestamptz | not null, default now() |

**Relations:** `VideoProcessingOutbox` belongs to `Video`.
**Indexes:** unique on `video_id`; partial index on `created_at` where `published_at IS NULL`.

### API Contracts

#### POST /videos (SI-NN.X)

**Request headers:**
- `Authorization: Bearer <access_token>`
- `Content-Type: application/json`

**Request body:**
- `fileName`: string, required
- `contentType`: string, required
- `fileSize`: integer, required; 1 byte through 10GB

**Response 201:**
- `id`: string (uuid)
- `status`: `uploading`
- `uploadId`: string
- `partSize`: integer
- `partCount`: integer
- `expiresAt`: string (date-time)

**Error responses:**
- 400 validation error: invalid metadata or file size outside the supported limit
- 401 `UNAUTHORIZED`: missing or invalid authentication
- 503 `STORAGE_UNAVAILABLE`: object storage cannot initiate the multipart upload

---

#### POST /videos/{videoId}/upload-parts (SI-NN.X)

**Request headers:**
- `Authorization: Bearer <access_token>`
- `Content-Type: application/json`

**Request body:**
- `partNumbers`: integer array, required; requested multipart part numbers

**Response 200:**
- `parts`: array of `{ partNumber, uploadUrl, expiresAt }`

**Error responses:**
- 401 `UNAUTHORIZED`: missing or invalid authentication
- 403 `VIDEO_FORBIDDEN`: caller is not the owner
- 404 `VIDEO_NOT_FOUND`: video does not exist
- 409 `UPLOAD_NOT_ACTIVE`: video is not in `uploading` state

---

#### POST /videos/{videoId}/complete-upload (SI-NN.X)

**Request headers:**
- `Authorization: Bearer <access_token>`
- `Content-Type: application/json`

**Request body:**
- `parts`: ordered array of `{ partNumber, etag }`, required

**Response 202:**
- `id`: string (uuid)
- `status`: `queued`

**Error responses:**
- 401 `UNAUTHORIZED`: missing or invalid authentication
- 403 `VIDEO_FORBIDDEN`: caller is not the owner
- 404 `VIDEO_NOT_FOUND`: video does not exist
- 409 `UPLOAD_NOT_ACTIVE`: upload is not active or is already complete
- 422 `UPLOAD_INCOMPLETE`: storage rejects the supplied part manifest
- 503 `QUEUE_UNAVAILABLE`: upload is complete but processing enqueue is pending reconciliation

---

#### POST /videos/{videoId}/retry-processing (SI-NN.X)

**Request headers:**
- `Authorization: Bearer <access_token>`

**Request body:** No content.

**Response 202:**
- `id`: string (uuid)
- `status`: `queued`

**Error responses:**
- 401 `UNAUTHORIZED`: missing or invalid authentication
- 403 `VIDEO_FORBIDDEN`: caller is not the owner
- 404 `VIDEO_NOT_FOUND`: video does not exist
- 409 `VIDEO_NOT_RETRYABLE`: video is not in `failed` state or source object is unavailable

---

#### GET /videos/{videoId}/playback-url (SI-NN.X)

**Authentication:** public; no `Authorization` header is required.

**Response 200:**
- `url`: string (short-lived signed object URL)
- `expiresAt`: string (date-time)
- `acceptRanges`: `bytes`

**Error responses:**
- 404 `VIDEO_NOT_FOUND`: video does not exist or is not ready
- 503 `STORAGE_UNAVAILABLE`: signed URL cannot be generated

---

#### GET /videos/{videoId}/download-url (SI-NN.X)

**Authentication:** public; no `Authorization` header is required.

**Response 200:**
- `url`: string (short-lived signed object URL with attachment disposition)
- `expiresAt`: string (date-time)
- `acceptRanges`: `bytes`

**Error responses:**
- 404 `VIDEO_NOT_FOUND`: video does not exist or is not ready
- 503 `STORAGE_UNAVAILABLE`: signed URL cannot be generated

#### Validation Rules — Video upload

- `fileName`: required, non-empty, bounded length; never used as an object key.
- `contentType`: required and allowlisted for supported video media types.
- `fileSize`: required integer, greater than zero and no more than 10GB.
- `partNumbers`: non-empty, unique integers within the active multipart upload's valid range.
- `parts`: complete, unique part-number set with non-empty ETags, sorted before completion.

### Authorization Matrix

| Endpoint | Anonymous | Authenticated | Owner |
|----------|-----------|---------------|-------|
| POST /videos | ✕ | ✓ | n/a |
| POST /videos/{videoId}/upload-parts | ✕ | ✓ | ✓ |
| POST /videos/{videoId}/complete-upload | ✕ | ✓ | ✓ |
| POST /videos/{videoId}/retry-processing | ✕ | ✓ | ✓ |
| GET /videos/{videoId}/playback-url | ✓ | n/a | n/a |
| GET /videos/{videoId}/download-url | ✓ | n/a | n/a |

### Error Catalog

| errorCode | HTTP | Trigger |
|-----------|------|---------|
| VIDEO_NOT_FOUND | 404 | Vídeo inexistente, ainda não pronto, ou sem objeto de origem disponível para a operação solicitada |
| VIDEO_FORBIDDEN | 403 | Usuário autenticado tenta alterar ou acessar upload que pertence a outra pessoa |
| UPLOAD_NOT_ACTIVE | 409 | Tentativa de enviar partes para upload que não está ativo ou finalizar upload fora do estado esperado |
| UPLOAD_INCOMPLETE | 422 | Manifesto de partes não pode ser concluído pelo armazenamento |
| VIDEO_NOT_RETRYABLE | 409 | Retentativa solicitada fora do estado `failed` ou sem arquivo de origem recuperável |
| STORAGE_UNAVAILABLE | 503 | Operação necessária no armazenamento indisponível |
| QUEUE_UNAVAILABLE | 503 | Job ainda não foi aceito; outbox/reconciliação deve reenfileirar sem perder o estado |

Error responses use the inherited shape `{ statusCode, error, message }` with the domain code in `error`.

### Events/Messages

#### video.processing.requested

**Payload:**

```json
{ "videoId": "uuid", "objectKey": "private object key" }
```

**Producer:** `VideosService` outbox publisher (per `phase-03-videos/TD-07`)
**Consumer:** isolated NestJS video worker (per `phase-03-videos/TD-03`, `phase-03-videos/TD-04`)
**Trigger:** multipart upload completes, or owner retries a failed processing job.
**Delivery semantics:** at-least-once; worker processing must be idempotent (per `phase-03-videos/TD-04`, `phase-03-videos/TD-07`).

#### video.processing.completed

**Payload:**

```json
{ "videoId": "uuid", "durationSeconds": 0, "width": 0, "height": 0, "format": "string", "thumbnailObjectKey": "private object key" }
```

**Producer:** isolated NestJS video worker (per `phase-03-videos/TD-04`)
**Consumer:** video persistence service
**Trigger:** ffprobe metadata extraction and thumbnail storage both succeed.
**Delivery semantics:** at-least-once; duplicate completion must not expose partial outputs (per `phase-03-videos/TD-04`, `phase-03-videos/TD-07`).

#### video.processing.failed

**Payload:**

```json
{ "videoId": "uuid", "attempt": 1, "failureReason": "safe summary" }
```

**Producer:** isolated NestJS video worker (per `phase-03-videos/TD-04`)
**Consumer:** video persistence service
**Trigger:** processing attempt fails; exhausted attempts transition the video to `failed`.
**Delivery semantics:** at-least-once; failure updates must be idempotent and preserve the original object for retry (per `phase-03-videos/TD-07`).

---

## Dependency Map

SI-03.1 (root — infraestrutura)
└── SI-03.2 — depende de SI-03.1 (infraestrutura disponível)
    └── SI-03.3 — depende de SI-03.2 (módulos e configuração de persistência)
        └── SI-03.4 — depende de SI-03.2 e SI-03.3 (storage configurado e estado persistido)
            ├── SI-03.5 — depende de SI-03.3 e SI-03.4 (ownership e operações multipart)
            └── SI-03.6 — depende de SI-03.1, SI-03.2, SI-03.3 e SI-03.4 (worker, fila, storage, outbox e objeto concluído)
                └── SI-03.7 — depende de SI-03.2, SI-03.3 e SI-03.6 (assinatura, ownership e vídeo pronto)

---

## Deliverables

- [x] SI-03.1 — Preparar infraestrutura de mídia
- [x] SI-03.2 — Configurar storage e fila de processamento
- [x] SI-03.3 — Persistir vídeos e solicitações de processamento
- [x] SI-03.4 — Orquestrar upload multipart para object storage
- [x] SI-03.5 — Expor contratos autenticados de upload
- [x] SI-03.6 — Processar vídeos em worker isolado
- [x] SI-03.7 — Autorizar streaming e download por URL assinada

**Full test suites:**

- [x] Backend tests pass (39 suites, 191 tests; run in `video-worker` for FFmpeg availability)
- [x] E2E tests pass (`docker compose exec nestjs-api npm run test:e2e -- --runInBand`)
- [x] Type/compilation checks pass (`docker compose exec nestjs-api npx tsc --noEmit`)
- [x] Lint passes (`docker compose exec nestjs-api npm run lint`)
- [x] Project builds successfully (`docker compose exec nestjs-api npm run build`)
