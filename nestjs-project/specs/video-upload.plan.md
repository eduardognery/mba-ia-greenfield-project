---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.5
target_file: test/video-upload.e2e-spec.ts
---

# API de upload de vídeos — Test Plan

## Application Overview

A API autenticada permite criar uma sessão de upload multipart, solicitar URLs assinadas para partes, concluir o manifesto e solicitar novamente o processamento de um vídeo com falha. As rotas validam metadados e limites de tamanho, autenticam o usuário e verificam ownership antes de operar sobre um vídeo.

## Test Scenarios

### 1. Contratos autenticados de upload de vídeos

**Setup:** limpar o banco de teste e inicializar o módulo HTTP NestJS com banco, storage e fila de teste; criar usuários autenticados e vídeos nos estados necessários.

#### 1.1. iniciar-upload-com-metadados-validos

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-11-30T14:10:57Z

**Steps:**
  1. API caller autenticado envia `POST /videos` com `fileName`, `contentType` permitido e `fileSize` dentro do limite de 10GB
    - expect: resposta `201` contém `id`, `status: uploading`, `uploadId`, `partSize`, `partCount` e `expiresAt`
    - expect: vídeo persistido pertence ao usuário autenticado e a API não recebeu bytes do arquivo
  2. API caller envia metadados inválidos ou tamanho acima de 10GB
    - expect: resposta `400` identifica erro de validação e nenhuma sessão multipart adicional é criada
  3. API caller envia a requisição sem credenciais
    - expect: resposta `401` com o formato de erro HTTP herdado

#### 1.2. solicitar-partes-e-proteger-upload-por-ownership

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-11-30T14:10:57Z

**Steps:**
  1. Owner envia `POST /videos/{videoId}/upload-parts` com números de partes válidos e únicos
    - expect: resposta `200` contém uma URL assinada e expiração para cada parte solicitada
  2. Owner solicita número vazio, duplicado ou fora do intervalo ativo
    - expect: resposta de validação rejeita a solicitação e nenhuma URL é emitida
  3. Outro usuário autenticado solicita partes para o vídeo
    - expect: resposta `403` contém `VIDEO_FORBIDDEN`
  4. API caller anônimo solicita partes
    - expect: resposta `401`

#### 1.3. concluir-upload-com-manifesto-e-enfileirar-uma-vez

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-11-30T14:10:57Z

**Steps:**
  1. Owner envia `POST /videos/{videoId}/complete-upload` com todas as partes em ordem e ETags válidos
    - expect: resposta `202` contém o `id` e `status: queued`
    - expect: estado do vídeo transita para `queued` e existe um único evento de outbox não publicado
  2. Owner repete a conclusão do mesmo upload
    - expect: a resposta representa o estado já concluído ou retorna o erro de estado previsto, sem criar evento de processamento duplicado
  3. Owner conclui com manifesto incompleto ou rejeitado pelo storage
    - expect: resposta `422` contém `UPLOAD_INCOMPLETE`
  4. Usuário não proprietário tenta concluir o upload
    - expect: resposta `403` contém `VIDEO_FORBIDDEN`

#### 1.4. solicitar-retentativa-apenas-para-video-com-falha

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-11-30T14:10:57Z

**Steps:**
  1. Owner solicita `POST /videos/{videoId}/retry-processing` para vídeo `failed` com objeto de origem disponível
    - expect: resposta `202` contém `status: queued` e uma solicitação de processamento é registrada
  2. Owner solicita retentativa para vídeo em estado diferente de `failed` ou sem objeto recuperável
    - expect: resposta `409` contém `VIDEO_NOT_RETRYABLE`
  3. Usuário não proprietário tenta solicitar retentativa
    - expect: resposta `403` contém `VIDEO_FORBIDDEN`

#### 1.5. mapear-autenticacao-e-identidade-de-video

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-11-30T14:10:57Z

**Steps:**
  1. API caller anônimo chama cada uma das quatro rotas de upload e processamento
    - expect: cada rota protegida retorna `401`
  2. Owner chama upload-parts, complete-upload ou retry-processing com ID inexistente
    - expect: resposta `404` contém `VIDEO_NOT_FOUND`
  3. Usuário autenticado não proprietário chama operação por `videoId`
    - expect: a operação retorna `403` com `VIDEO_FORBIDDEN` conforme a matriz de autorização
