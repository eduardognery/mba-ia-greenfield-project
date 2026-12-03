import { MigrationInterface, QueryRunner } from 'typeorm';

export class LinkVideosToChannels1796050002000 implements MigrationInterface {
  name = 'LinkVideosToChannels1796050002000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE "videos" ADD COLUMN "channel_id" uuid',
    );
    await queryRunner.query(
      'UPDATE "videos" SET "channel_id" = "channels"."id" FROM "channels" WHERE "channels"."user_id" = "videos"."owner_id"',
    );
    await queryRunner.query(
      'ALTER TABLE "videos" ALTER COLUMN "channel_id" SET NOT NULL',
    );
    await queryRunner.query(
      'ALTER TABLE "videos" DROP CONSTRAINT "FK_videos_owner_id"',
    );
    await queryRunner.query(
      'DROP INDEX "public"."IDX_videos_owner_id_created_at"',
    );
    await queryRunner.query('ALTER TABLE "videos" DROP COLUMN "owner_id"');
    await queryRunner.query(
      'CREATE INDEX "IDX_videos_channel_id_created_at" ON "videos" ("channel_id", "created_at")',
    );
    await queryRunner.query(
      'ALTER TABLE "videos" ADD CONSTRAINT "FK_videos_channel_id" FOREIGN KEY ("channel_id") REFERENCES "channels"("id") ON DELETE NO ACTION ON UPDATE NO ACTION',
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE "videos" ADD COLUMN "owner_id" uuid');
    await queryRunner.query(
      'UPDATE "videos" SET "owner_id" = "channels"."user_id" FROM "channels" WHERE "channels"."id" = "videos"."channel_id"',
    );
    await queryRunner.query(
      'ALTER TABLE "videos" ALTER COLUMN "owner_id" SET NOT NULL',
    );
    await queryRunner.query(
      'ALTER TABLE "videos" DROP CONSTRAINT "FK_videos_channel_id"',
    );
    await queryRunner.query(
      'DROP INDEX "public"."IDX_videos_channel_id_created_at"',
    );
    await queryRunner.query('ALTER TABLE "videos" DROP COLUMN "channel_id"');
    await queryRunner.query(
      'CREATE INDEX "IDX_videos_owner_id_created_at" ON "videos" ("owner_id", "created_at")',
    );
    await queryRunner.query(
      'ALTER TABLE "videos" ADD CONSTRAINT "FK_videos_owner_id" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION',
    );
  }
}
