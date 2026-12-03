import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateVideosAndProcessingOutbox1796050000000
  implements MigrationInterface
{
  name = 'CreateVideosAndProcessingOutbox1796050000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."videos_status_enum" AS ENUM('draft', 'uploading', 'uploaded', 'queued', 'processing', 'ready', 'failed')`,
    );
    await queryRunner.query(
      `CREATE TABLE "videos" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "owner_id" uuid NOT NULL, "status" "public"."videos_status_enum" NOT NULL, "original_object_key" character varying NOT NULL, "multipart_upload_id" character varying, "title" character varying, "duration_seconds" numeric, "width" integer, "height" integer, "format" character varying, "thumbnail_object_key" character varying, "failure_reason" character varying, "processing_attempts" integer NOT NULL DEFAULT 0, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_videos_id" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_videos_owner_id_created_at" ON "videos" ("owner_id", "created_at")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_videos_status_updated_at" ON "videos" ("status", "updated_at")`,
    );
    await queryRunner.query(
      `ALTER TABLE "videos" ADD CONSTRAINT "FK_videos_owner_id" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `CREATE TABLE "video_processing_outbox" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "video_id" uuid NOT NULL, "event_type" character varying NOT NULL, "payload" jsonb NOT NULL, "published_at" TIMESTAMP WITH TIME ZONE, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_video_processing_outbox_id" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_video_processing_outbox_video_id" ON "video_processing_outbox" ("video_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_video_processing_outbox_unpublished_created_at" ON "video_processing_outbox" ("created_at") WHERE "published_at" IS NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "video_processing_outbox" ADD CONSTRAINT "FK_video_processing_outbox_video_id" FOREIGN KEY ("video_id") REFERENCES "videos"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "video_processing_outbox" DROP CONSTRAINT "FK_video_processing_outbox_video_id"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_video_processing_outbox_unpublished_created_at"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."UQ_video_processing_outbox_video_id"`,
    );
    await queryRunner.query(`DROP TABLE "video_processing_outbox"`);
    await queryRunner.query(
      `ALTER TABLE "videos" DROP CONSTRAINT "FK_videos_owner_id"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_videos_status_updated_at"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_videos_owner_id_created_at"`,
    );
    await queryRunner.query(`DROP TABLE "videos"`);
    await queryRunner.query(`DROP TYPE "public"."videos_status_enum"`);
  }
}
