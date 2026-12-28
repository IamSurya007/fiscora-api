import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Accounts were sent with colorValue as text, so phones skipped them and moved
 * their sync cursor past them. Bumping updatedAt makes phones ask again.
 */
export class ResendAccounts1798600000000 implements MigrationInterface {
  name = 'ResendAccounts1798600000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`UPDATE "accounts" SET "updatedAt" = now()`);
  }

  // Nothing to undo: only the "changed at" time moved.
  async down(): Promise<void> {}
}
