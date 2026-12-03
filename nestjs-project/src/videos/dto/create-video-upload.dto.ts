import { ApiProperty } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { MAX_VIDEO_SIZE } from '../storage/video-storage.service';

const ALLOWED_VIDEO_TYPES = [
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/x-matroska',
  'video/mpeg',
  'video/ogg',
];

export class CreateVideoUploadDto {
  @ApiProperty({ example: 'lesson-01.mp4', maxLength: 255 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  fileName: string;

  @ApiProperty({ enum: ALLOWED_VIDEO_TYPES, example: 'video/mp4' })
  @IsString()
  @IsIn(ALLOWED_VIDEO_TYPES)
  contentType: string;

  @ApiProperty({ example: 104857600, minimum: 1, maximum: MAX_VIDEO_SIZE })
  @IsInt()
  @Min(1)
  @Max(MAX_VIDEO_SIZE)
  fileSize: number;
}
