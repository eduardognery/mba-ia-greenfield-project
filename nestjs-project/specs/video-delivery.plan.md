---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.7
target_file: test/video-delivery.e2e-spec.ts
---

# API de entrega de vídeo — Test Plan

## Application Overview

A API autenticada autoriza playback e download de vídeos prontos por meio de URLs assinadas de curta duração. O NestJS retorna somente a URL e seus metadados; o objeto privado é entregue diretamente pelo storage, com suporte a byte ranges e disposição de anexo para download.

## Test Scenarios

### 1. Contratos de playback e download de vídeo

**Setup:** limpar o banco de teste e inicializar o módulo HTTP NestJS com storage S3 compatível de teste; criar um usuário autenticado e vídeos prontos com objetos de origem existentes.

#### 1.1. autorizar-playback-e-retornar-url-assinada

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-11-30T14:10:57Z

**Steps:**
  1. API caller autenticado solicita `GET /videos/{videoId}/playback-url` para vídeo pronto
    - expect: resposta `200` contém URL assinada, `expiresAt` de curta duração e `acceptRanges: bytes`
  2. API caller anônimo solicita playback
    - expect: resposta `401`
  3. Storage signer falha ao gerar a URL
    - expect: resposta `503` contém `STORAGE_UNAVAILABLE`

#### 1.2. retornar-url-de-download-com-disposition-de-anexo

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-11-30T14:10:57Z

**Steps:**
  1. API caller autenticado solicita `GET /videos/{videoId}/download-url` para vídeo pronto
    - expect: resposta `200` contém URL assinada de curta duração e `acceptRanges: bytes`
    - expect: requisição ao objeto assinado configura `Content-Disposition` como attachment
  2. API caller solicita um byte range usando a URL assinada retornada
    - expect: storage responde `206 Partial Content` com `Content-Range` correspondente

#### 1.3. rejeitar-video-inexistente-ou-nao-pronto

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-11-30T14:10:57Z

**Steps:**
  1. Usuário autenticado solicita playback ou download para vídeo inexistente ou ainda não pronto
    - expect: cada endpoint responde `404` com `VIDEO_NOT_FOUND`
  2. Storage signer falha para um vídeo pronto
    - expect: endpoint responde `503` com `STORAGE_UNAVAILABLE`

#### 1.4. manter-bytes-fora-da-resposta-da-api

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-11-30T14:10:57Z

**Steps:**
  1. Usuário autenticado solicita uma URL de playback ou download
    - expect: corpo da resposta contém somente URL e metadados de entrega
    - expect: resposta não contém bytes do vídeo e a API não faz proxy do corpo do objeto
