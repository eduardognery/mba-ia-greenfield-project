import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';
import { VideoProcessingOutbox } from './video-processing-outbox.entity';
import { VideoStatus } from './video-status.enum';

@Entity('videos')
@Index('IDX_videos_owner_id_created_at', ['owner_id', 'created_at'])
@Index('IDX_videos_status_updated_at', ['status', 'updated_at'])
export class Video {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  owner_id: string;

  @ManyToOne(() => User, { nullable: false })
  @JoinColumn({ name: 'owner_id' })
  owner: User;

  @Column({
    type: 'enum',
    enum: VideoStatus,
    enumName: 'videos_status_enum',
  })
  status: VideoStatus;

  @Column({ type: 'varchar' })
  original_object_key: string;

  @Column({ type: 'bigint', default: 0 })
  file_size: string;

  @Column({ type: 'varchar', nullable: true })
  multipart_upload_id: string | null;

  @Column({ type: 'varchar', nullable: true })
  title: string | null;

  @Column({ type: 'numeric', nullable: true })
  duration_seconds: string | null;

  @Column({ type: 'integer', nullable: true })
  width: number | null;

  @Column({ type: 'integer', nullable: true })
  height: number | null;

  @Column({ type: 'varchar', nullable: true })
  format: string | null;

  @Column({ type: 'varchar', nullable: true })
  thumbnail_object_key: string | null;

  @Column({ type: 'varchar', nullable: true })
  failure_reason: string | null;

  @Column({ type: 'integer', default: 0 })
  processing_attempts: number;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at: Date;

  @OneToOne(() => VideoProcessingOutbox, (outbox) => outbox.video)
  processing_outbox: VideoProcessingOutbox | null;
}
