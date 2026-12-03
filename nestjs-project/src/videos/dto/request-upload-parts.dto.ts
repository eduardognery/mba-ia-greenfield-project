import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsInt,
  Max,
  Min,
} from 'class-validator';
import { MAX_MULTIPART_PARTS } from '../storage/video-storage.service';

export class RequestUploadPartsDto {
  @ApiProperty({
    type: [Number],
    example: [1, 2],
    minItems: 1,
    uniqueItems: true,
  })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(MAX_MULTIPART_PARTS, { each: true })
  partNumbers: number[];
}
