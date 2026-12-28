import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Records created on the web were saved without a clientId. The mobile app
 * skips those, yet its sync cursor moves past them, so they never reached the
 * phone. Give each one its own id as clientId, and touch updatedAt so devices
 * that already skipped it pull it again.
 */
export class BackfillClientIds1798500000000 implements MigrationInterface {
  name = 'BackfillClientIds1798500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const table of ['accounts', 'expenses', 'loans', 'investments', 'budgets', 'category_rules']) {
      await queryRunner.query(
        `UPDATE "${table}" t SET "clientId" = t."id", "updatedAt" = now()
         WHERE t."clientId" IS NULL
           AND NOT EXISTS (SELECT 1 FROM "${table}" o WHERE o."userId" = t."userId" AND o."clientId" = t."id")`,
      );
    }
  }

  public async down(): Promise<void> {
    // Devices may already hold these records by clientId: removing it would
    // break their sync, so there is nothing to undo.
  }
}
