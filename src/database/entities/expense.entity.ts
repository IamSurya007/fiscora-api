import { Entity, PrimaryColumn, Column, CreateDateColumn, UpdateDateColumn, ManyToOne, JoinColumn, Index, BeforeInsert } from 'typeorm';
import { User } from './user.entity';
import { PaymentMethod, ExpenseSource } from '../enums';
import { randomUUID } from 'crypto';

@Entity('expenses')
@Index(['userId', 'date'])
@Index(['userId', 'category'])
export class Expense {
  @PrimaryColumn('varchar')
  id: string;

  @BeforeInsert()
  generateId() {
    if (!this.id) {
      this.id = randomUUID();
    }
    // Devices identify records by clientId and skip any without one, so a
    // record created on the web uses its own id.
    this.clientId ??= this.id;
  }

  @Column()
  userId: string;

  @Column('float')
  amount: number;

  /** Display name of the parent category (kept for older clients / Sheets). */
  @Column()
  category: string;

  /** Parent category id, e.g. `food` (see src/categories/taxonomy.generated.ts). */
  @Column({ type: 'varchar', nullable: true })
  @Index()
  categoryId: string | null;

  /** Subcategory id, e.g. `food.delivery`. */
  @Column({ type: 'varchar', nullable: true })
  subcategoryId: string | null;

  /** Display name of the subcategory. */
  @Column({ type: 'varchar', nullable: true })
  subcategory: string | null;

  @Column({ type: 'text', nullable: true })
  note: string | null;

  @Column({ type: 'timestamp with time zone' })
  date: Date;

  @Column({
    type: 'varchar',
    default: PaymentMethod.UPI,
  })
  method: PaymentMethod;

  @Column({
    type: 'varchar',
    default: ExpenseSource.MANUAL,
  })
  source: ExpenseSource;

  @Column({ type: 'varchar', nullable: true })
  merchant: string | null;

  @Column({ type: 'varchar', default: 'default_bank' })
  @Index()
  accountId: string;

  /** For a transfer between the user's own accounts: the account receiving the money. */
  @Column({ type: 'varchar', nullable: true })
  transferAccountId: string | null;

  @Column({ type: 'boolean', default: true })
  isCountedAsSpend: boolean;

  /** Category lines of a split transaction: [{categoryId, subcategoryId?, amount}]. */
  @Column({ type: 'jsonb', nullable: true })
  splits: { categoryId: string; subcategoryId?: string | null; amount: number }[] | null;

  /** Budgets count this cost over this many months (1 = just the month paid). */
  @Column({ type: 'int', default: 1 })
  spreadMonths: number;

  /** 'personal' or 'business' (for freelancers/owners using one account for both). */
  @Column({ type: 'varchar', default: 'personal' })
  scope: string;

  /** TDS deducted by the payer on a business receipt (e.g. 10% under 194J), in rupees. */
  @Column({ type: 'float', nullable: true })
  tdsAmount: number | null;

  /** Auto-captured (e.g. from SMS) and not yet confirmed by the user. */
  @Column({ type: 'boolean', default: false })
  needsReview: boolean;

  @Column({ type: 'varchar', nullable: true })
  @Index()
  clientId: string | null;

  @Column({ type: 'int', default: 1 })
  version: number;

  @Column({ type: 'boolean', default: false })
  isDeleted: boolean;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;

  @ManyToOne(() => User, (user) => user.expenses, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user: User;
}
