import { Injectable, BadRequestException } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { Expense } from '../database/entities/expense.entity';
import { Loan } from '../database/entities/loan.entity';
import { Investment } from '../database/entities/investment.entity';
import { Budget } from '../database/entities/budget.entity';
import { CategoryRule } from '../database/entities/category-rule.entity';
import { Account } from '../database/entities/account.entity';
import { Category } from '../database/entities/category.entity';
import { resolveLegacyCategory, SYSTEM_BY_ID } from '../categories/category-resolver';
import { LEGACY_CATEGORY_MAP } from '../categories/taxonomy.generated';
import { ownAccountId } from '../accounts/account-id.util';
import { openingForTarget, recomputeBalances } from '../accounts/account-balance';
import { ExpensesService } from '../expenses/expenses.service';
import { currentIstMonth, istMonthOf } from '../utils/ledger';
import { normalizeRepayments } from '../loans/emi';

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : d);

const ENTITY_CLASSES: Record<string, Function> = {
  expense: Expense,
  loan: Loan,
  investment: Investment,
  budget: Budget,
  category_rule: CategoryRule,
  account: Account,
  category: Category,
};

/** JSON with object keys sorted, so equal jsonb values compare equal whatever their key order. */
const stableStringify = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v)
      .sort()
      .filter((k) => (v as any)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stableStringify((v as any)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v ?? null);
};

/** undefined stays undefined (field not sent); '' / null -> null; strings parsed. */
const optNum = (v: unknown, parse: (s: string) => number): number | null | undefined => {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const n = typeof v === 'string' ? parse(v) : Number(v);
  return Number.isFinite(n) ? n : null;
};

@Injectable()
export class SyncService {
  constructor(
    @InjectRepository(Expense)
    private readonly expenseRepo: Repository<Expense>,
    @InjectRepository(Loan)
    private readonly loanRepo: Repository<Loan>,
    @InjectRepository(Investment)
    private readonly investmentRepo: Repository<Investment>,
    @InjectRepository(Budget)
    private readonly budgetRepo: Repository<Budget>,
    @InjectRepository(CategoryRule)
    private readonly categoryRuleRepo: Repository<CategoryRule>,
    @InjectRepository(Account)
    private readonly accountRepo: Repository<Account>,
    @InjectRepository(Category)
    private readonly categoryRepo: Repository<Category>,
    @InjectDataSource()
    private readonly dataSource: DataSource,
    private readonly expensesService: ExpensesService,
  ) {}

  private getRepository(entityType: string): Repository<any> {
    switch (entityType) {
      case 'expense':
        return this.expenseRepo;
      case 'loan':
        return this.loanRepo;
      case 'investment':
        return this.investmentRepo;
      case 'budget':
        return this.budgetRepo;
      case 'category_rule':
        return this.categoryRuleRepo;
      case 'account':
        return this.accountRepo;
      case 'category':
        return this.categoryRepo;
      default:
        throw new BadRequestException(`Invalid entity type: ${entityType}`);
    }
  }

  /**
   * Budgets are keyed by parent category id. Older clients send a legacy
   * name ("Groceries"); custom categories are UUIDs and are kept as-is.
   */
  private normalizeBudgetCategory(category: string | undefined): string {
    const value = (category ?? '').trim();
    const system = SYSTEM_BY_ID.get(value);
    if (system) return system.parentId ?? system.id;
    const lower = value.toLowerCase();
    const isKnownName =
      LEGACY_CATEGORY_MAP[lower] !== undefined ||
      [...SYSTEM_BY_ID.values()].some((c) => c.name.toLowerCase() === lower);
    return isKnownName ? resolveLegacyCategory(value).categoryId : value || 'misc';
  }

  private mapPayloadToFields(entityType: string, payload: any): any {
    if (!payload) return {};
    switch (entityType) {
      case 'expense': {
        const isCountedAsSpend = payload.isCountedAsSpend !== undefined
          ? Boolean(payload.isCountedAsSpend)
          : (payload.is_counted_as_spend !== undefined ? Boolean(payload.is_counted_as_spend) : true);
        const amount = typeof payload.amount === 'string' ? parseFloat(payload.amount) : (payload.amount || 0);
        const derived = payload.categoryId
          ? { categoryId: payload.categoryId, subcategoryId: payload.subcategoryId || null }
          : resolveLegacyCategory(payload.category, amount < 0);
        return {
          amount,
          category: payload.category || SYSTEM_BY_ID.get(derived.categoryId)?.name || 'Other',
          categoryId: derived.categoryId,
          subcategoryId: derived.subcategoryId || null,
          subcategory: payload.subcategory || null,
          note: payload.note || null,
          date: payload.date ? new Date(payload.date) : new Date(),
          method: payload.method || 'UPI',
          source: payload.source || 'MANUAL',
          merchant: payload.merchant || null,
          accountId: payload.accountId || 'default_bank',
          transferAccountId: payload.transferAccountId || null,
          needsReview: Boolean(payload.needsReview),
          ...(Array.isArray(payload.splits) ? { splits: payload.splits.length ? payload.splits : null } : {}),
          ...(payload.spreadMonths !== undefined
            ? { spreadMonths: Math.min(24, Math.max(1, parseInt(payload.spreadMonths, 10) || 1)) }
            : {}),
          ...(payload.scope === 'business' || payload.scope === 'personal' ? { scope: payload.scope } : {}),
          ...(payload.tdsAmount !== undefined
            ? { tdsAmount: payload.tdsAmount === null || payload.tdsAmount === '' ? null : Number(payload.tdsAmount) || null }
            : {}),
          isCountedAsSpend,
          createdAt: payload.createdAt ? new Date(payload.createdAt) : undefined,
        };
      }
      case 'account':
        return {
          id: payload.id || undefined,
          name: payload.name || 'Primary Bank Account',
          type: payload.type || 'bank',
          // currentBalance is derived on the server; clients send openingBalance.
          ...(payload.openingBalance !== undefined && payload.openingBalance !== null
            ? { openingBalance: typeof payload.openingBalance === 'string' ? parseFloat(payload.openingBalance) : payload.openingBalance }
            : {}),
          creditLimit: typeof payload.creditLimit === 'string' ? parseFloat(payload.creditLimit) : (payload.creditLimit || 0),
          accountNumberLast4: payload.accountNumberLast4 || null,
          ...(['personal', 'business', 'mixed'].includes(payload.ownership) ? { ownership: payload.ownership } : {}),
          statementDay: payload.statementDay ?? null,
          dueDay: payload.dueDay ?? null,
          colorValue: typeof payload.colorValue === 'string' ? parseInt(payload.colorValue, 10) : (payload.colorValue !== undefined ? payload.colorValue : 4280962800),
          createdAt: payload.createdAt ? new Date(payload.createdAt) : undefined,
        };
      case 'loan':
        return {
          type: payload.type || 'TAKEN',
          name: payload.name || 'Friend',
          principal: typeof payload.principal === 'string' ? parseFloat(payload.principal) : (payload.principal || 0),
          total: typeof payload.total === 'string' ? parseFloat(payload.total) : (payload.total || 0),
          interestRate: typeof payload.interestRate === 'string' ? parseFloat(payload.interestRate) : (payload.interestRate || 0),
          repaymentDate: payload.repaymentDate ? new Date(payload.repaymentDate) : null,
          status: payload.status || 'ACTIVE',
          notes: payload.notes || null,
          // EMI fields: a client that predates them omits the keys, and
          // undefined leaves the stored values alone (TypeORM skips it).
          isEmi: payload.isEmi === undefined ? undefined : Boolean(payload.isEmi),
          emiAmount: optNum(payload.emiAmount, parseFloat),
          tenureMonths: optNum(payload.tenureMonths, (v) => parseInt(v, 10)),
          emiStartDate: payload.emiStartDate === undefined
            ? undefined
            : (payload.emiStartDate ? String(payload.emiStartDate).substring(0, 10) : null),
          emiDayOfMonth: optNum(payload.emiDayOfMonth, (v) => parseInt(v, 10)),
          repayments: payload.repayments === undefined ? undefined : normalizeRepayments(payload.repayments),
          createdAt: payload.createdAt ? new Date(payload.createdAt) : undefined,
        };
      case 'investment':
        return {
          type: payload.type || 'RD',
          name: payload.name || 'Investment',
          monthlyAmount: typeof payload.monthlyAmount === 'string' ? parseFloat(payload.monthlyAmount) : (payload.monthlyAmount || 0),
          principal: typeof payload.principal === 'string' ? parseFloat(payload.principal) : (payload.principal || 0),
          maturityAmount: typeof payload.maturityAmount === 'string' ? parseFloat(payload.maturityAmount) : (payload.maturityAmount || 0),
          ...(payload.currentValue !== undefined
            ? {
                currentValue: payload.currentValue === null ? null : Number(payload.currentValue),
                valueUpdatedAt: payload.valueUpdatedAt ? new Date(payload.valueUpdatedAt) : new Date(),
              }
            : {}),
          durationMonths: typeof payload.durationMonths === 'string' ? parseInt(payload.durationMonths, 10) : (payload.durationMonths || 12),
          // The mobile app does not send a rate for investments: leave the
          // stored value alone (undefined is skipped by TypeORM on save).
          interestRate: payload.interestRate === undefined
            ? undefined
            : (typeof payload.interestRate === 'string' ? parseFloat(payload.interestRate) : (payload.interestRate || 0)),
          startDate: payload.startDate ? new Date(payload.startDate) : new Date(),
          maturityDate: payload.maturityDate ? new Date(payload.maturityDate) : new Date(),
          institution: payload.institution || null,
          createdAt: payload.createdAt ? new Date(payload.createdAt) : undefined,
        };
      case 'budget':
        return {
          month: payload.month || '',
          category: this.normalizeBudgetCategory(payload.category),
          limit: typeof payload.limit === 'string' ? parseFloat(payload.limit) : (payload.limit || 0),
          ...(payload.rollover !== undefined ? { rollover: Boolean(payload.rollover) } : {}),
          createdAt: payload.createdAt ? new Date(payload.createdAt) : undefined,
        };
      case 'category_rule': {
        const derived = payload.categoryId
          ? { categoryId: payload.categoryId, subcategoryId: payload.subcategoryId || null }
          : resolveLegacyCategory(payload.category);
        return {
          merchant: payload.merchant || '',
          category: payload.category || SYSTEM_BY_ID.get(derived.categoryId)?.name || 'Other',
          categoryId: derived.categoryId,
          subcategoryId: derived.subcategoryId || null,
          createdAt: payload.createdAt ? new Date(payload.createdAt) : undefined,
        };
      }
      case 'category':
        return {
          name: (payload.name || 'Category').toString().slice(0, 64),
          icon: payload.icon || 'tag',
          color: /^#[0-9a-fA-F]{6}$/.test(payload.color ?? '') ? payload.color : '#9CA3AF',
          kind: ['expense', 'income', 'transfer'].includes(payload.kind) ? payload.kind : 'expense',
          parentId: payload.parentId || null,
          isSystem: Boolean(payload.isSystem),
          isHidden: Boolean(payload.isHidden),
          sortOrder: typeof payload.sortOrder === 'number' ? Math.trunc(payload.sortOrder) : 0,
        };
      default:
        return {};
    }
  }

  private getPayload(entityType: string, record: any): any {
    if (!record) return {};
    switch (entityType) {
      case 'expense':
        return {
          amount: record.amount,
          category: record.category,
          categoryId: record.categoryId || '',
          subcategoryId: record.subcategoryId || '',
          subcategory: record.subcategory || '',
          note: record.note || '',
          date: iso(record.date),
          method: record.method,
          source: record.source,
          merchant: record.merchant || '',
          accountId: record.accountId || 'default_bank',
          transferAccountId: record.transferAccountId || '',
          needsReview: Boolean(record.needsReview),
          splits: record.splits ?? [],
          spreadMonths: record.spreadMonths ?? 1,
          scope: record.scope ?? 'personal',
          tdsAmount: record.tdsAmount ?? null,
          isCountedAsSpend: record.isCountedAsSpend ?? true,
          createdAt: iso(record.createdAt),
        };
      case 'account':
        return {
          id: record.id,
          name: record.name,
          type: record.type,
          currentBalance: record.currentBalance,
          openingBalance: record.openingBalance,
          creditLimit: record.creditLimit,
          accountNumberLast4: record.accountNumberLast4 || '',
          ownership: record.ownership ?? 'personal',
          statementDay: record.statementDay ?? null,
          dueDay: record.dueDay ?? null,
          colorValue: record.colorValue,
          createdAt: iso(record.createdAt),
        };
      case 'loan':
        return {
          type: record.type,
          name: record.name,
          principal: record.principal,
          total: record.total,
          interestRate: record.interestRate,
          repaymentDate: record.repaymentDate instanceof Date
            ? record.repaymentDate.toISOString().substring(0, 10)
            : (record.repaymentDate ? record.repaymentDate.substring(0, 10) : null),
          status: record.status,
          notes: record.notes || '',
          isEmi: Boolean(record.isEmi),
          emiAmount: record.emiAmount ?? null,
          tenureMonths: record.tenureMonths ?? null,
          emiStartDate: record.emiStartDate
            ? (record.emiStartDate instanceof Date
              ? record.emiStartDate.toISOString().substring(0, 10)
              : String(record.emiStartDate).substring(0, 10))
            : null,
          emiDayOfMonth: record.emiDayOfMonth ?? null,
          repayments: record.repayments ?? [],
          createdAt: iso(record.createdAt),
        };
      case 'investment':
        return {
          type: record.type,
          name: record.name,
          monthlyAmount: record.monthlyAmount,
          principal: record.principal,
          maturityAmount: record.maturityAmount,
          currentValue: record.currentValue ?? null,
          valueUpdatedAt: record.valueUpdatedAt ? new Date(record.valueUpdatedAt).toISOString() : null,
          durationMonths: record.durationMonths,
          interestRate: record.interestRate ?? 0,
          startDate: record.startDate instanceof Date
            ? record.startDate.toISOString().substring(0, 10)
            : (record.startDate ? record.startDate.substring(0, 10) : ''),
          maturityDate: record.maturityDate instanceof Date
            ? record.maturityDate.toISOString().substring(0, 10)
            : (record.maturityDate ? record.maturityDate.substring(0, 10) : ''),
          institution: record.institution || '',
        };
      case 'budget':
        return {
          month: record.month,
          category: record.category,
          limit: record.limit,
          rollover: Boolean(record.rollover),
        };
      case 'category_rule':
        return {
          merchant: record.merchant,
          category: record.category,
          categoryId: record.categoryId || '',
          subcategoryId: record.subcategoryId || '',
        };
      case 'category':
        return {
          name: record.name,
          icon: record.icon,
          color: record.color,
          kind: record.kind,
          parentId: record.parentId,
          isSystem: record.isSystem,
          isHidden: record.isHidden,
          sortOrder: record.sortOrder,
        };
      default:
        return {};
    }
  }

  private hasDiverged(entityType: string, serverRecord: any, payload: any): boolean {
    if (!payload) return false;
    const mapped = this.mapPayloadToFields(entityType, payload);
    for (const key of Object.keys(mapped)) {
      const serverVal = serverRecord[key];
      const incomingVal = mapped[key];
      if (serverVal === undefined || incomingVal === undefined) continue;

      if (serverVal instanceof Date || (serverVal && typeof serverVal === 'object' && serverVal.getTime)) {
        const serverTime = new Date(serverVal).getTime();
        const incomingTime = incomingVal ? new Date(incomingVal).getTime() : 0;
        if (Math.abs(serverTime - incomingTime) > 1000) {
          return true;
        }
        continue;
      }

      // jsonb columns (loan repayments, expense splits): two separate arrays
      // are never ===, so compare their contents.
      if ((serverVal && typeof serverVal === 'object') || (incomingVal && typeof incomingVal === 'object')) {
        const norm = (v: unknown) => (Array.isArray(v) && v.length === 0 ? null : v);
        if (stableStringify(norm(serverVal)) !== stableStringify(norm(incomingVal))) return true;
        continue;
      }

      if (serverVal !== incomingVal) {
        if (!serverVal && !incomingVal) continue;
        if (typeof serverVal === 'number' && typeof incomingVal === 'number') {
          if (serverVal !== incomingVal) return true;
          continue;
        }
        return true;
      }
    }
    return false;
  }

  /**
   * App versions before derived balances push an absolute currentBalance and no
   * openingBalance. Turn that into the opening balance that produces it, so
   * their "Adjust balance" keeps working.
   */
  private async applyLegacyBalance(
    manager: EntityManager,
    entityType: string,
    userId: string,
    payload: any,
    mapped: any,
    account: { id?: string; clientId?: string | null; type?: string },
  ) {
    if (entityType !== 'account' || mapped.openingBalance !== undefined) return;
    const target = typeof payload?.currentBalance === 'string' ? parseFloat(payload.currentBalance) : payload?.currentBalance;
    if (typeof target !== 'number' || !Number.isFinite(target)) return;
    mapped.openingBalance = await openingForTarget(manager.getRepository(Expense), userId, {
      id: account.id ?? '',
      clientId: account.clientId ?? null,
      type: (mapped.type ?? account.type ?? 'bank') as any,
    }, target);
  }

  /** Fields for a new row. Account ids are client-chosen but global, so never reuse another user's. */
  private async mapForInsert(repo: Repository<any>, entityType: string, userId: string, payload: any) {
    const mapped: any = this.mapChecked(entityType, payload);
    if (entityType === 'account') mapped.id = await ownAccountId(repo, userId, mapped.id);
    return mapped;
  }

  /** Fields for updating an existing row: the primary key never changes. */
  private mapForUpdate(entityType: string, payload: any) {
    const mapped: any = this.mapChecked(entityType, payload);
    delete mapped.id;
    return mapped;
  }

  /** NaN/Infinity (e.g. parseFloat("abc")) would poison every sum; reject the op instead. */
  private mapChecked(entityType: string, payload: any) {
    const mapped: any = this.mapPayloadToFields(entityType, payload);
    for (const [key, value] of Object.entries(mapped)) {
      if (typeof value === 'number' && !Number.isFinite(value)) {
        throw new BadRequestException(`${entityType}.${key} must be a finite number`);
      }
    }
    return mapped;
  }

  private async findExistingRecord(
    repo: Repository<any>,
    entityType: string,
    userId: string,
    clientId: string,
    payload: any,
  ): Promise<any> {
    let record = await repo.findOne({ where: { userId, clientId } });
    if (record) return record;

    if (entityType === 'budget' && payload?.month && payload?.category) {
      record = await repo.findOne({
        where: {
          userId,
          month: payload.month,
          category: this.normalizeBudgetCategory(payload.category),
        },
      });
    } else if (entityType === 'account' && payload?.id) {
      record = await repo.findOne({
        where: {
          id: payload.id,
          userId,
        },
      });
    }
    return record;
  }

  private async ensureAccountExists(manager: EntityManager, userId: string, accountId: string): Promise<boolean> {
    const accountRepo = manager.getRepository(Account);
    const existing = await accountRepo.findOne({
      where: [
        { id: accountId, userId },
        { clientId: accountId, userId },
      ],
    });
    if (existing) return true;

    if (accountId === 'default_bank') {
      const defaultAcc = accountRepo.create({
        id: await ownAccountId(accountRepo, userId, 'default_bank'),
        clientId: 'default_bank',
        userId,
        name: 'Default Bank Account',
        type: 'bank',
        currentBalance: 0,
        creditLimit: 0,
        accountNumberLast4: '0000',
        colorValue: 4280962800,
        version: 1,
        isDeleted: false,
      });
      await accountRepo.save(defaultAcc);
      return true;
    }
    return false;
  }

  private applied(clientId: string, record: any, extra: Record<string, unknown> = {}) {
    return {
      clientId,
      status: 'applied',
      serverId: record.id,
      serverVersion: record.version,
      serverUpdatedAt: record.updatedAt ? record.updatedAt.toISOString() : new Date().toISOString(),
      ...extra,
    };
  }

  async processBatch(userId: string, entityType: string, operations: any[]): Promise<any[]> {
    this.getRepository(entityType); // rejects unknown entity types
    const entityClass = ENTITY_CLASSES[entityType];

    // Serialise batches per user + entity type. Two overlapping batches with
    // the same clientId (retry racing the original request) could otherwise
    // both miss `findExistingRecord` and insert duplicate rows. The lock is
    // released when the transaction ends.
    //
    // Every read and write runs on the transaction's own connection. Using the
    // injected repositories here would take a second pooled connection while
    // this one is held, and enough concurrent batches would exhaust the pool.
    const results: any[] = await this.dataSource.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`sync:${userId}:${entityType}`]);
      const repo = manager.getRepository(entityClass);
      const out: any[] = [];
      for (const op of operations) {
        // A failed statement aborts the whole Postgres transaction. The
        // savepoint confines it to this op: it is rejected, the rest apply.
        await manager.query('SAVEPOINT sync_op');
        try {
          out.push(await this.processOperation(manager, repo, userId, entityType, op));
          await manager.query('RELEASE SAVEPOINT sync_op');
        } catch (err) {
          await manager.query('ROLLBACK TO SAVEPOINT sync_op');
          console.error(
            `Sync ${entityType} ${op?.operationType} ${op?.clientId} rejected: ${(err as Error)?.message ?? err}`,
          );
          out.push({ clientId: op?.clientId, status: 'rejected' });
        }
      }
      return out;
    });

    if (entityType === 'expense' || entityType === 'account') {
      await recomputeBalances(this.accountRepo, this.expenseRepo, userId);
    }
    if (entityType === 'expense') {
      this.alertOnSyncedExpenses(userId, operations, results).catch((err) =>
        console.error(`Budget alert after sync failed: ${err.message}`),
      );
    }
    return results;
  }

  /**
   * Budget alerts used to fire only for expenses created on the web. Run them
   * for synced (mobile/SMS) expenses too, limited to the current IST month so a
   * reinstall replaying old history doesn't alert about past months.
   */
  private async alertOnSyncedExpenses(userId: string, operations: any[], results: any[]) {
    const thisMonth = currentIstMonth();
    for (let i = 0; i < operations.length; i++) {
      const op = operations[i];
      if (results[i]?.status !== 'applied') continue;
      if (op.operationType !== 'CREATE' && op.operationType !== 'UPDATE') continue;
      const expense = await this.expenseRepo.findOne({ where: { userId, clientId: op.clientId } });
      if (!expense || expense.isDeleted || istMonthOf(expense.date) !== thisMonth) continue;
      await this.expensesService.checkBudgetAlert(userId, expense);
    }
  }

  private async processOperation(
    manager: EntityManager,
    repo: Repository<any>,
    userId: string,
    entityType: string,
    op: any,
  ): Promise<any> {
    const { clientId, operationType, clientVersion, payload } = op;
    if (!clientId) {
      return { clientId, status: 'rejected' };
    }

    if (entityType === 'expense' && (operationType === 'CREATE' || operationType === 'UPDATE')) {
      const targetAccountId = payload?.accountId || 'default_bank';
      const validAccount = await this.ensureAccountExists(manager, userId, targetAccountId);
      if (!validAccount) {
        return { clientId, status: 'rejected' };
      }
    }

    const existing = await this.findExistingRecord(repo, entityType, userId, clientId, payload);

    if (operationType === 'CREATE') {
      if (!existing) {
        const mapped = await this.mapForInsert(repo, entityType, userId, payload);
        await this.applyLegacyBalance(manager, entityType, userId, payload, mapped, { id: mapped.id, clientId, type: mapped.type });
        const entity = repo.create({
          ...mapped,
          userId,
          clientId,
          version: 1,
          isDeleted: false,
        });
        await repo.save(entity);
        return this.applied(clientId, entity);
      }

      // The record already exists. A CREATE whose version is not newer than
      // the server's is a replay: a retry, or the same record created again
      // after a reinstall (SMS re-import, re-created SMS account). That is
      // idempotent: the server copy wins and is sent back, and a record the
      // user deleted stays deleted.
      //
      // Exception: if the server copy was never changed after it was created
      // (version 1) and the replay differs, the device edited the record
      // before it saw the create acknowledged. Keep that edit.
      const editedBeforeAck =
        !existing.isDeleted && (existing.version || 1) === 1 && this.hasDiverged(entityType, existing, payload);
      if ((clientVersion || 1) <= (existing.version || 1) && !editedBeforeAck) {
        return this.applied(clientId, existing, {
          isDeleted: Boolean(existing.isDeleted),
          serverPayload: existing.isDeleted ? undefined : this.getPayload(entityType, existing),
        });
      }

      // Newer local version (edited before the first push was acknowledged).
      const mapped = this.mapForUpdate(entityType, payload);
      await this.applyLegacyBalance(manager, entityType, userId, payload, mapped, existing);
      Object.assign(existing, mapped);
      existing.clientId = clientId;
      existing.version = (existing.version || 1) + 1;
      existing.updatedAt = new Date();
      await repo.save(existing);
      return this.applied(clientId, existing);
    }

    if (operationType === 'UPDATE') {
      if (!existing) {
        // Upsert if not found
        const mapped = await this.mapForInsert(repo, entityType, userId, payload);
        await this.applyLegacyBalance(manager, entityType, userId, payload, mapped, { id: mapped.id, clientId, type: mapped.type });
        const entity = repo.create({
          ...mapped,
          userId,
          clientId,
          version: 1,
          isDeleted: false,
        });
        await repo.save(entity);
        return this.applied(clientId, entity);
      }

      // A deleted record stays deleted: an edit from a device that had not
      // seen the delete must not bring it back.
      if (existing.isDeleted) {
        return this.applied(clientId, existing, { isDeleted: true });
      }

      // clientVersion is the server version the device last saw. If the
      // server moved on since then and the edit differs, someone else
      // changed it: let the user choose instead of silently overwriting.
      const diverged = this.hasDiverged(entityType, existing, payload);
      if ((existing.version || 1) > (clientVersion || 1) && diverged) {
        return {
          clientId,
          status: 'conflict',
          serverId: existing.id,
          serverVersion: existing.version,
          serverUpdatedAt: existing.updatedAt?.toISOString?.() ?? existing.updatedAt,
          remotePayload: this.getPayload(entityType, existing),
        };
      }
      const mapped = this.mapForUpdate(entityType, payload);
      await this.applyLegacyBalance(manager, entityType, userId, payload, mapped, existing);
      Object.assign(existing, mapped);
      existing.clientId = clientId; // Associate this clientId with the record
      existing.version = (existing.version || 1) + 1;
      existing.updatedAt = new Date();
      await repo.save(existing);
      return this.applied(clientId, existing);
    }

    if (operationType === 'DELETE') {
      if (!existing) {
        // If doesn't exist, create it as soft-deleted to keep tombstone
        const mapped = await this.mapForInsert(repo, entityType, userId, payload);
        const entity = repo.create({
          ...mapped,
          userId,
          clientId,
          version: clientVersion || 1,
          isDeleted: true,
        });
        await repo.save(entity);
        return this.applied(clientId, entity);
      }
      existing.isDeleted = true;
      existing.clientId = clientId; // Associate this clientId with the record
      existing.version = (existing.version || 1) + 1;
      existing.updatedAt = new Date();
      await repo.save(existing);
      return this.applied(clientId, existing);
    }

    return { clientId, status: 'rejected' };
  }

  /**
   * Cursor format: `<ISO updatedAt>|<id>`. The id tie-breaker makes paging
   * exact when several rows share an updatedAt (bulk imports), which a plain
   * `updatedAt > since` cursor skipped at page boundaries. A bare ISO date
   * from older clients is still accepted.
   */
  async pull(userId: string, entityType: string, since?: string, limit: number = 200): Promise<any> {
    if (entityType === 'account') {
      await recomputeBalances(this.accountRepo, this.expenseRepo, userId);
    }
    const repo = this.getRepository(entityType);
    const pageSize = Math.min(Math.max(limit || 200, 1), 500);

    // Postgres keeps microseconds, JS dates (and so the cursor) only
    // milliseconds: compare and order on the millisecond-truncated value, or
    // rows within the same millisecond would be skipped or repeated.
    const updatedMs = `date_trunc('milliseconds', "entity"."updatedAt")`;

    const queryBuilder = repo.createQueryBuilder('entity')
      .where('entity.userId = :userId', { userId });

    if (since) {
      const [datePart, idPart] = since.split('|');
      const sinceDate = new Date(datePart);
      if (!isNaN(sinceDate.getTime())) {
        if (idPart) {
          queryBuilder.andWhere(
            `(${updatedMs} > :sinceDate OR (${updatedMs} = :sinceDate AND "entity"."id" > :sinceId))`,
            { sinceDate, sinceId: idPart },
          );
        } else {
          queryBuilder.andWhere(`${updatedMs} > :sinceDate`, { sinceDate });
        }
      }
    }

    queryBuilder
      .orderBy(updatedMs, 'ASC')
      .addOrderBy('entity.id', 'ASC')
      .limit(pageSize + 1);

    const fetched = await queryBuilder.getMany();
    const hasMore = fetched.length > pageSize;
    const records = hasMore ? fetched.slice(0, pageSize) : fetched;

    const activeRecords = records.filter(r => !r.isDeleted);
    const deletedRecords = records.filter(r => r.isDeleted);

    const formattedRecords = activeRecords.map(r => {
      const payload = this.getPayload(entityType, r);
      return {
        id: r.id,
        clientId: r.clientId,
        version: r.version,
        updatedAt: r.updatedAt.toISOString(),
        isDeleted: false,
        payload,
        ...payload,
      };
    });

    const tombstones = deletedRecords.map(r => r.clientId).filter(cid => !!cid);

    let nextCursor = since ?? null;
    if (records.length > 0) {
      const last = records[records.length - 1];
      nextCursor = `${last.updatedAt.toISOString()}|${last.id}`;
    }

    return {
      records: formattedRecords,
      tombstones,
      nextCursor,
      hasMore,
    };
  }
}
