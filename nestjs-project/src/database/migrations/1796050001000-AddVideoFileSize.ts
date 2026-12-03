import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddVideoFileSize1796050001000 implements MigrationInterface {
  name = 'AddVideoFileSize1796050001000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE "videos" ADD COLUMN IF NOT EXISTS "file_size" bigint NOT NULL DEFAULT 0',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE "videos" DROP COLUMN "file_size"');
  }
}
