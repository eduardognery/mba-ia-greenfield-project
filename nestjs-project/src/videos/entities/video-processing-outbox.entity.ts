import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  OneToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Video } from './video.entity';

export const VIDEO_PROCESSING_REQUESTED = 'video.processing.requested';

export interface VideoProcessingRequestedPayload {
  videoId: string;
  objectKey: string;
}

@Entity('video_processing_outbox')
@Index('UQ_video_processing_outbox_video_id', ['video_id'], { unique: true })
@Index('IDX_video_processing_outbox_unpublished_created_at', ['created_at'], {
  where: '"published_at" IS NULL',
})
export class VideoProcessingOutbox {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  video_id: string;

  @OneToOne(() => Video, (video) => video.processing_outbox, {
    nullable: false,
  })
  @JoinColumn({ name: 'video_id' })
  video: Video;

  @Column({ type: 'varchar' })
  event_type: string;

  @Column({ type: 'jsonb' })
  payload: VideoProcessingRequestedPayload;

  @Column({ type: 'timestamptz', nullable: true })
  published_at: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;
}
