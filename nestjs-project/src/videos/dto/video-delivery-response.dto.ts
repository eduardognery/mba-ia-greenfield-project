import { ApiProperty } from '@nestjs/swagger';

export class VideoDeliveryResponseDto {
  @ApiProperty({ format: 'url' })
  url: string;

  @ApiProperty({ format: 'date-time' })
  expiresAt: Date;

  @ApiProperty({ enum: ['bytes'] })
  acceptRanges: 'bytes';
}
