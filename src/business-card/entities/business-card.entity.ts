import { Column, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';

export const CARD_THEMES = ['navy', 'blue', 'green', 'maroon', 'light'] as const;
export type CardTheme = (typeof CARD_THEMES)[number];

/**
 * A digital visiting card the user can share by QR code, contact file or link.
 * One per user. Nothing here is visible to others until `isPublic` is on.
 */
@Entity('business_cards')
export class BusinessCard {
  @PrimaryColumn('varchar', { primaryKeyConstraintName: 'PK_business_cards' })
  userId: string;

  @Column({ type: 'varchar', length: 80, nullable: true })
  name: string | null;

  @Column({ type: 'varchar', length: 80, nullable: true })
  title: string | null;

  @Column({ type: 'varchar', length: 120, nullable: true })
  businessName: string | null;

  @Column({ type: 'varchar', length: 160, nullable: true })
  tagline: string | null;

  @Column({ type: 'varchar', length: 10, nullable: true })
  phone: string | null;

  @Column({ type: 'varchar', length: 160, nullable: true })
  email: string | null;

  @Column({ type: 'varchar', length: 200, nullable: true })
  website: string | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  address: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  upiId: string | null;

  @Column({ type: 'varchar', length: 15, nullable: true })
  gstin: string | null;

  @Column({ type: 'varchar', length: 20, default: 'navy' })
  theme: CardTheme;

  /** Random part of the public link; made when the card is first published. */
  @Index('UQ_business_cards_slug', { unique: true })
  @Column({ type: 'varchar', length: 32, nullable: true })
  slug: string | null;

  @Column({ type: 'boolean', default: false })
  isPublic: boolean;

  @UpdateDateColumn()
  updatedAt: Date;
}
