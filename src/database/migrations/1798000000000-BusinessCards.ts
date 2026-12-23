import { MigrationInterface, QueryRunner } from 'typeorm';

/** Digital visiting cards (one per user). */
export class BusinessCards1798000000000 implements MigrationInterface {
  name = 'BusinessCards1798000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "business_cards" ("userId" character varying NOT NULL, "name" character varying(80), "title" character varying(80), "businessName" character varying(120), "tagline" character varying(160), "phone" character varying(10), "email" character varying(160), "website" character varying(200), "address" character varying(300), "upiId" character varying(100), "gstin" character varying(15), "theme" character varying(20) NOT NULL DEFAULT 'navy', "slug" character varying(32), "isPublic" boolean NOT NULL DEFAULT false, "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_business_cards" PRIMARY KEY ("userId"))`,
    );
    await queryRunner.query(`CREATE UNIQUE INDEX "UQ_business_cards_slug" ON "business_cards" ("slug")`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "business_cards"`);
  }
}
