import { ApiProperty } from '@nestjs/swagger';

export class CreateVideoUploadResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ enum: ['uploading'] })
  status: 'uploading';

  @ApiProperty()
  uploadId: string;

  @ApiProperty({ type: 'integer' })
  partSize: number;

  @ApiProperty({ type: 'integer' })
  partCount: number;

  @ApiProperty({ format: 'date-time' })
  expiresAt: Date;
}

export class SignedUploadPartDto {
  @ApiProperty({ type: 'integer' })
  partNumber: number;

  @ApiProperty({ format: 'url' })
  uploadUrl: string;

  @ApiProperty({ format: 'date-time' })
  expiresAt: Date;
}

export class UploadPartsResponseDto {
  @ApiProperty({ type: [SignedUploadPartDto] })
  parts: SignedUploadPartDto[];
}

export class QueuedVideoResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ enum: ['queued'] })
  status: 'queued';
}
