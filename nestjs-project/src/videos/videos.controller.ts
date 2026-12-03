import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { CompleteVideoUploadDto } from './dto/complete-video-upload.dto';
import { CreateVideoUploadDto } from './dto/create-video-upload.dto';
import { RequestUploadPartsDto } from './dto/request-upload-parts.dto';
import {
  CreateVideoUploadResponseDto,
  QueuedVideoResponseDto,
  UploadPartsResponseDto,
} from './dto/video-upload-response.dto';
import { VideosService } from './videos.service';
import { VideoDeliveryResponseDto } from './dto/video-delivery-response.dto';
import { VideosDeliveryService } from './videos-delivery.service';

@ApiTags('videos')
@ApiBearerAuth('access-token')
@Controller('videos')
export class VideosController {
  constructor(
    private readonly videosService: VideosService,
    private readonly videosDeliveryService: VideosDeliveryService,
  ) {}

  @Post()
  @ApiOperation({ summary: 'Start a multipart video upload' })
  @ApiResponse({
    status: 201,
    description: 'Multipart upload created',
    type: CreateVideoUploadResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid upload metadata or file size',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Authentication required',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 503,
    description: 'Storage unavailable',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async createUpload(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateVideoUploadDto,
  ): Promise<CreateVideoUploadResponseDto> {
    const upload = await this.videosService.createUpload(user.sub, dto);
    return { ...upload, status: 'uploading' };
  }

  @Post(':videoId/upload-parts')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Request signed URLs for video upload parts' })
  @ApiResponse({
    status: 200,
    description: 'Signed part URLs created',
    type: UploadPartsResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid part numbers',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Authentication required',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 403,
    description: 'Video is owned by another user',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Upload is not active',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 503,
    description: 'Storage unavailable',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  requestParts(
    @CurrentUser() user: JwtPayload,
    @Param('videoId', ParseUUIDPipe) videoId: string,
    @Body() dto: RequestUploadPartsDto,
  ) {
    return this.videosService.signUploadParts(
      user.sub,
      videoId,
      dto.partNumbers,
    );
  }

  @Post(':videoId/complete-upload')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Complete a multipart video upload' })
  @ApiResponse({
    status: 202,
    description: 'Upload completed and queued',
    type: QueuedVideoResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid parts manifest',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Authentication required',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 403,
    description: 'Video is owned by another user',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Upload is not active',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 422,
    description: 'Upload manifest rejected by storage',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 503,
    description: 'Storage or processing queue unavailable',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async completeUpload(
    @CurrentUser() user: JwtPayload,
    @Param('videoId', ParseUUIDPipe) videoId: string,
    @Body() dto: CompleteVideoUploadDto,
  ): Promise<QueuedVideoResponseDto> {
    const video = await this.videosService.completeUpload(
      user.sub,
      videoId,
      dto.parts,
    );
    return { id: video.id, status: 'queued' };
  }

  @Post(':videoId/retry-processing')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Retry processing a failed video' })
  @ApiResponse({
    status: 202,
    description: 'Video processing queued',
    type: QueuedVideoResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Authentication required',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 403,
    description: 'Video is owned by another user',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'Video cannot be retried',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 503,
    description: 'Storage or processing queue unavailable',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async retryProcessing(
    @CurrentUser() user: JwtPayload,
    @Param('videoId', ParseUUIDPipe) videoId: string,
  ): Promise<QueuedVideoResponseDto> {
    const video = await this.videosService.retryProcessing(user.sub, videoId);
    return { id: video.id, status: 'queued' };
  }

  @Get(':videoId/playback-url')
  @ApiOperation({ summary: 'Get a signed playback URL for a ready video' })
  @ApiResponse({
    status: 200,
    description: 'Signed playback URL',
    type: VideoDeliveryResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Authentication required',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not ready',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 503,
    description: 'Storage signing failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  playbackUrl(
    @Param('videoId', ParseUUIDPipe) videoId: string,
  ): Promise<VideoDeliveryResponseDto> {
    return this.videosDeliveryService.createPlaybackUrl(videoId);
  }

  @Get(':videoId/download-url')
  @ApiOperation({ summary: 'Get a signed attachment URL for a ready video' })
  @ApiResponse({
    status: 200,
    description: 'Signed download URL',
    type: VideoDeliveryResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Authentication required',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not ready',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 503,
    description: 'Storage signing failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  downloadUrl(
    @Param('videoId', ParseUUIDPipe) videoId: string,
  ): Promise<VideoDeliveryResponseDto> {
    return this.videosDeliveryService.createDownloadUrl(videoId);
  }
}
