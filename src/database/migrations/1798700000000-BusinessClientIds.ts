import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Lets the business creates (customer, entry, invoice) be sent twice safely.
 * Adds an empty "clientId" column to three tables and one index each. No
 * existing row is changed: every old row keeps clientId NULL, and the unique
 * indexes ignore NULLs, so they cannot fail on existing data.
 */
const INDEXES: [table: string, index: string][] = [
  ['parties', 'IDX_parties_user_client'],
  ['ledger_entries', 'IDX_ledger_entries_user_client'],
  ['invoices', 'IDX_invoices_user_client'],
];

export class BusinessClientIds1798700000000 implements MigrationInterface {
  name = 'BusinessClientIds1798700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const [table, index] of INDEXES) {
      await queryRunner.query(
        `ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "clientId" character varying`,
      );
      await queryRunner.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS "${index}" ON "${table}" ("userId", "clientId") WHERE "clientId" IS NOT NULL`,
      );
    }
  }

  /** Only the client ids are lost; the records themselves stay. */
  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const [table, index] of INDEXES) {
      await queryRunner.query(`DROP INDEX IF EXISTS "${index}"`);
      await queryRunner.query(
        `ALTER TABLE "${table}" DROP COLUMN IF EXISTS "clientId"`,
      );
    }
  }
}
