import { Injectable, NotFoundException, ForbiddenException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, Between, Like } from 'typeorm';
import { Expense } from '../database/entities/expense.entity';
import { Budget } from '../database/entities/budget.entity';
import { Account } from '../database/entities/account.entity';
import { CreateExpenseDto } from './dto/create-expense.dto';
import { UpdateExpenseDto } from './dto/update-expense.dto';
import { QueryExpenseDto } from './dto/query-expense.dto';
import { NotificationsService } from '../notifications/notifications.service';
import { currentIstMonth, istDateOf, istDayStart, istMonthOf, istMonthRange, isPersonalIncome, isPersonalSpend, LedgerEntry, defaultScopeFor, MONTH_REGEX, toPaise } from '../utils/ledger';
import { accountForUnassigned, createDefaultAccount, DEFAULT_ACCOUNT } from '../accounts/default-account';
import { createOnce } from '../utils/create-once';
import { CategoriesService } from '../categories/categories.service';
import { resolveLegacyCategory } from '../categories/category-resolver';
import { recomputeBalances } from '../accounts/account-balance';

const TRANSFER_CATEGORY = { categoryId: 'transfers', subcategoryId: 'transfers.self' };

/** Split lines must account for the whole transaction (to the paisa). */
function assertSplitsAddUp(splits: { amount: number }[] | undefined, total: number) {
  if (!splits || splits.length === 0) return;
  const sum = toPaise(splits.reduce((t, l) => t + l.amount, 0));
  if (Math.abs(sum - total) > 0.01) {
    throw new BadRequestException(`Split lines add up to ${sum}, not ${total}`);
  }
}

@Injectable()
export class ExpensesService {
  constructor(
    @InjectRepository(Expense)
    private readonly expensesRepository: Repository<Expense>,
    @InjectRepository(Budget)
    private readonly budgetsRepository: Repository<Budget>,
    @InjectRepository(Account)
    private readonly accountsRepository: Repository<Account>,
    private readonly notificationsService: NotificationsService,
    private readonly categoriesService: CategoriesService,
  ) {}

  /**
   * A transfer moves money between two of the user's own accounts, e.g. a
   * card bill paid from savings. It is always filed as a self transfer so it
   * never counts as spend or income.
   */
  private async validateTransferTarget(
    userId: string,
    fromAccountId: string,
    transferAccountId?: string | null,
  ): Promise<string | null> {
    if (!transferAccountId) return null;
    if (transferAccountId.trim() === DEFAULT_ACCOUNT) {
      // Another account may stand in for it on a transaction that names none,
      // but a transfer must not land in an account the user did not choose.
      const account = await createDefaultAccount(this.accountsRepository, userId);
      if (account.isDeleted) throw new BadRequestException('The account this transfer goes to was removed');
    }
    const to = await this.validateAndGetAccountId(userId, transferAccountId);
    if (to === fromAccountId) {
      throw new BadRequestException('A transfer needs two different accounts');
    }
    return to;
  }

  private async validateAndGetAccountId(userId: string, accountId?: string): Promise<string> {
    const targetId = accountId && accountId.trim() !== '' ? accountId.trim() : DEFAULT_ACCOUNT;

    const account = await this.accountsRepository.findOne({
      where: [
        { id: targetId, userId, isDeleted: false },
        { clientId: targetId, userId, isDeleted: false },
      ],
    });

    if (account) {
      // Store the id devices know the account by (mobile matches on clientId).
      return account.clientId ?? account.id;
    }

    if (targetId === DEFAULT_ACCOUNT) {
      const account = await accountForUnassigned(this.accountsRepository, userId);
      return account.clientId ?? account.id;
    }

    throw new BadRequestException(`Account with id '${targetId}' not found for user`);
  }

  /** Without an explicit scope, a business account's transactions are business. */
  private async defaultScope(userId: string, accountId: string): Promise<'personal' | 'business'> {
    const account = await this.accountsRepository.findOne({
      where: [
        { id: accountId, userId, isDeleted: false },
        { clientId: accountId, userId, isDeleted: false },
      ],
    });
    return defaultScopeFor(account?.ownership);
  }

  async create(userId: string, dto: CreateExpenseDto): Promise<Expense> {
    const validAccountId = await this.validateAndGetAccountId(userId, dto.accountId);

    const ids = dto.categoryId
      ? { categoryId: dto.categoryId, subcategoryId: dto.subcategoryId ?? null }
      : resolveLegacyCategory(dto.category, false);

    assertSplitsAddUp(dto.splits, dto.amount);
    const { isCredit, transferAccountId, ...fields } = dto;
    const transferTo = await this.validateTransferTarget(userId, validAccountId, transferAccountId);
    const scope = dto.scope ?? (await this.defaultScope(userId, validAccountId));
    const expense = this.expensesRepository.create({
      ...fields,
      scope,
      amount: isCredit ? -dto.amount : dto.amount,
      transferAccountId: transferTo,
      ...(transferTo ? TRANSFER_CATEGORY : { categoryId: ids.categoryId, subcategoryId: ids.subcategoryId }),
      userId,
      accountId: validAccountId,
      isCountedAsSpend: dto.isCountedAsSpend ?? true,
      date: new Date(dto.date),
    });

    const { record: savedExpense, repeated } = await createOnce(
      this.expensesRepository,
      'expense',
      userId,
      dto.clientId,
      (m) => m.save(expense),
    );
    await this.refreshBalances(userId);
    if (repeated) return savedExpense;

    // Trigger budget check asynchronously
    this.checkBudgetAlert(userId, savedExpense).catch(err => {
      console.error(`Failed to check budget alert: ${err.message}`);
    });

    return savedExpense;
  }

  /** One month, or a search across all months. Newest first, in pages. */
  async findAll(userId: string, query: QueryExpenseDto): Promise<Expense[]> {
    const qb = this.expensesRepository
      .createQueryBuilder('e')
      .where('e.userId = :userId AND e.isDeleted = false', { userId });

    const term = query.q?.trim();
    if (term) {
      // Escape LIKE wildcards so "50%" searches for the text, not a pattern.
      const like = `%${term.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
      const columns = ['e.merchant', 'e.note', 'e.category', 'e.subcategory'];
      const matches = columns.map((c) => `${c} ILIKE :like`);
      const amount = Number(term.replace(/[₹,\s]/g, ''));
      // Numbers also match the exact amount, money in or out.
      if (Number.isFinite(amount) && amount > 0) matches.push('abs(e.amount) = :amount');
      qb.andWhere(`(${matches.join(' OR ')})`, { like, amount });
    } else {
      const { start, end } = istMonthRange(query.month);
      qb.andWhere('e.date >= :start AND e.date < :end', { start, end });
    }

    if (query.category) qb.andWhere('e.category = :category', { category: query.category });
    if (query.categoryId) {
      // A category id matches expenses in that category or subcategory.
      qb.andWhere('(e.categoryId = :categoryId OR e.subcategoryId = :categoryId)', { categoryId: query.categoryId });
    }
    if (query.source) qb.andWhere('e.source = :source', { source: query.source });
    if (query.needsReview) qb.andWhere('e.needsReview = true');

    if (query.cursor) {
      const last = await this.expensesRepository.findOne({ where: { id: query.cursor, userId }, select: { id: true } });
      // Starting again from the top would repeat rows the caller already has.
      if (!last) throw new BadRequestException('cursor is not one of your transactions');
      qb.andWhere(
        '(e.date, e.id) < (SELECT c.date, c.id FROM expenses c WHERE c.id = :cursor)',
        { cursor: query.cursor },
      );
    }

    return qb
      .orderBy('e.date', 'DESC')
      .addOrderBy('e.id', 'DESC')
      .take(query.limit ?? 50)
      .getMany();
  }

  async findOne(userId: string, id: string): Promise<Expense> {
    const expense = await this.findOwned(userId, id);
    if (expense.isDeleted) throw new NotFoundException('Expense not found');
    return expense;
  }

  /** The user's expense, also when it is already deleted. */
  private async findOwned(userId: string, id: string): Promise<Expense> {
    const expense = await this.expensesRepository.findOne({ where: { id } });
    if (!expense) {
      throw new NotFoundException('Expense not found');
    }
    if (expense.userId !== userId) {
      throw new ForbiddenException("You cannot access another user's expense");
    }
    return expense;
  }

  async update(userId: string, id: string, dto: UpdateExpenseDto): Promise<Expense> {
    const expense = await this.findOne(userId, id);
    const before = { accountId: expense.accountId, amount: expense.amount, transferAccountId: expense.transferAccountId };

    // Sent back unchanged, it stays where it is, also when that account was removed.
    if (dto.accountId !== undefined && (dto.accountId?.trim() || DEFAULT_ACCOUNT) !== expense.accountId) {
      expense.accountId = await this.validateAndGetAccountId(userId, dto.accountId);
    }
    if (dto.isCountedAsSpend !== undefined) expense.isCountedAsSpend = dto.isCountedAsSpend;
    if (dto.amount !== undefined || dto.isCredit !== undefined) {
      const magnitude = dto.amount ?? Math.abs(expense.amount);
      const credit = dto.isCredit ?? expense.amount < 0;
      expense.amount = credit ? -magnitude : magnitude;
    }
    if (dto.category !== undefined) expense.category = dto.category;
    if (dto.categoryId !== undefined) {
      expense.categoryId = dto.categoryId;
      expense.subcategoryId = dto.subcategoryId ?? null;
      expense.subcategory = dto.subcategory ?? null;
    } else if (dto.category !== undefined) {
      const ids = resolveLegacyCategory(dto.category, expense.amount < 0);
      expense.categoryId = ids.categoryId;
      expense.subcategoryId = ids.subcategoryId;
    }
    if (dto.transferAccountId !== undefined) {
      if (!dto.transferAccountId || dto.transferAccountId !== expense.transferAccountId) {
        expense.transferAccountId = await this.validateTransferTarget(userId, expense.accountId, dto.transferAccountId);
      } else if (expense.transferAccountId === expense.accountId) {
        throw new BadRequestException('A transfer needs two different accounts');
      }
      if (expense.transferAccountId) Object.assign(expense, TRANSFER_CATEGORY);
    }
    if (dto.scope !== undefined) expense.scope = dto.scope;
    if (dto.splits !== undefined) {
      assertSplitsAddUp(dto.splits, Math.abs(expense.amount));
      expense.splits = dto.splits.length ? dto.splits : null;
    }
    if (dto.spreadMonths !== undefined) expense.spreadMonths = dto.spreadMonths;
    if (dto.tdsAmount !== undefined) expense.tdsAmount = dto.tdsAmount;
    if (dto.needsReview !== undefined) expense.needsReview = dto.needsReview;
    // Editing a captured transaction is reviewing it.
    else if (expense.needsReview) expense.needsReview = false;
    if (dto.note !== undefined) expense.note = dto.note;
    if (dto.date !== undefined) expense.date = new Date(dto.date);
    if (dto.method !== undefined) expense.method = dto.method;
    if (dto.source !== undefined) expense.source = dto.source;
    if (dto.merchant !== undefined) expense.merchant = dto.merchant;
    // Bump the version so offline clients accept this edit on their next pull.
    expense.version = (expense.version || 1) + 1;

    const saved = await this.expensesRepository.save(expense);
    if (
      before.accountId !== saved.accountId ||
      before.amount !== saved.amount ||
      before.transferAccountId !== saved.transferAccountId
    ) {
      await this.refreshBalances(userId);
    }

    if (dto.category !== undefined || dto.categoryId !== undefined || dto.amount !== undefined || dto.date !== undefined || dto.isCountedAsSpend !== undefined) {
      this.checkBudgetAlert(userId, saved).catch(err => {
        console.error(`Failed to check budget alert after update: ${err.message}`);
      });
    }

    return saved;
  }

  async remove(userId: string, id: string): Promise<void> {
    const expense = await this.findOwned(userId, id);
    // Deleting again (a repeated request) must not look like a new change.
    if (expense.isDeleted) return;
    // Soft delete so the mobile app receives a tombstone on its next pull.
    expense.isDeleted = true;
    expense.version = (expense.version || 1) + 1;
    await this.expensesRepository.save(expense);
    await this.refreshBalances(userId);
  }

  /** Balances are derived from transactions (see accounts/account-balance.ts). */
  private async refreshBalances(userId: string) {
    await recomputeBalances(this.accountsRepository, this.expensesRepository, userId);
  }

  async getSummary(userId: string, month?: string) {
    const targetMonth = month ?? currentIstMonth();
    if (!MONTH_REGEX.test(targetMonth)) {
      throw new BadRequestException('Month must be in YYYY-MM format');
    }

    const { start, end } = istMonthRange(targetMonth);

    const [expenses, names] = await Promise.all([
      this.expensesRepository.find({
        where: {
          userId,
          isDeleted: false,
          date: Between(start, new Date(end.getTime() - 1)),
        },
      }),
      this.categoriesService.namesForUser(userId),
    ]);

    const spendExpenses = expenses.filter(isPersonalSpend);

    const totalExpenses = toPaise(spendExpenses.reduce((sum, exp) => sum + exp.amount, 0));
    // Credits are stored as negative amounts; transfers are neither side.
    const totalIncome = toPaise(expenses.filter(isPersonalIncome).reduce((sum, exp) => sum - exp.amount, 0));
    const balance = toPaise(totalIncome - totalExpenses);

    // Group by parent category, with a subcategory breakdown.
    type Bucket = { total: number; count: number; subs: Map<string, { total: number; count: number }> };
    const categoryMap = new Map<string, Bucket>();
    for (const exp of spendExpenses) {
      const ids = exp.categoryId
        ? { categoryId: exp.categoryId, subcategoryId: exp.subcategoryId }
        : resolveLegacyCategory(exp.category, false);
      const bucket = categoryMap.get(ids.categoryId) ?? { total: 0, count: 0, subs: new Map() };
      bucket.total += exp.amount;
      bucket.count += 1;
      if (ids.subcategoryId) {
        const sub = bucket.subs.get(ids.subcategoryId) ?? { total: 0, count: 0 };
        sub.total += exp.amount;
        sub.count += 1;
        bucket.subs.set(ids.subcategoryId, sub);
      }
      categoryMap.set(ids.categoryId, bucket);
    }

    const byCategory = [...categoryMap.entries()]
      .map(([categoryId, b]) => ({
        category: names.name(categoryId) ?? categoryId,
        categoryId,
        total: toPaise(b.total),
        count: b.count,
        subcategories: [...b.subs.entries()]
          .map(([subcategoryId, s]) => ({
            subcategory: names.name(subcategoryId) ?? subcategoryId,
            subcategoryId,
            total: toPaise(s.total),
            count: s.count,
          }))
          .sort((x, y) => y.total - x.total),
      }))
      .sort((x, y) => y.total - x.total);

    return {
      month: targetMonth,
      totalExpenses,
      totalIncome,
      balance,
      byCategory,
    };
  }

  /**
   * Personal spend on each of the last [days] IST calendar days, today first.
   * Today counts as day one, and days without spending are included as zero.
   */
  async getDailySpend(userId: string, days: number, now = new Date()) {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const todayStart = istDayStart(now);
    const start = new Date(todayStart.getTime() - (days - 1) * DAY_MS);
    const [expenses, names] = await Promise.all([
      this.expensesRepository.find({
        where: { userId, isDeleted: false, date: Between(start, new Date(todayStart.getTime() + DAY_MS - 1)) },
        order: { date: 'DESC', id: 'DESC' },
      }),
      this.categoriesService.namesForUser(userId),
    ]);

    type Item = { amount: number; category: string; merchant: string | null };
    const byDate = new Map<string, { date: string; total: number; items: Item[] }>();
    for (let i = 0; i < days; i++) {
      const date = istDateOf(new Date(todayStart.getTime() - i * DAY_MS));
      byDate.set(date, { date, total: 0, items: [] });
    }
    for (const e of expenses.filter(isPersonalSpend)) {
      const bucket = byDate.get(istDateOf(e.date));
      if (!bucket) continue;
      const categoryId = e.categoryId ?? resolveLegacyCategory(e.category, false).categoryId;
      bucket.total += e.amount;
      bucket.items.push({
        amount: e.amount,
        category: names.name(categoryId) ?? categoryId,
        merchant: e.merchant || null,
      });
    }
    return [...byDate.values()];
  }

  /**
   * Budgets are keyed by parent category id. The mobile app stores limits
   * that apply to every month under month 'all'; a month-specific budget wins.
   * Alerts once when this expense pushes the category across 80% or 100%,
   * instead of on every expense after 80%. Public so synced expenses alert too.
   */
  /** [known] keeps what was read for a category and month, for a caller with many expenses to check. */
  async checkBudgetAlert(
    userId: string,
    expense: LedgerEntry & { date: Date | string },
    known: Map<string, { budget?: Budget; totalSpent: number }> = new Map(),
  ): Promise<void> {
    if (!isPersonalSpend(expense)) return;
    const categoryId = (expense.categoryId ?? resolveLegacyCategory(expense.category).categoryId)?.split('.')[0];
    if (!categoryId) return;
    const month = istMonthOf(expense.date);

    const key = `${month}|${categoryId}`;
    const state = known.get(key) ?? (await this.budgetState(userId, month, categoryId));
    known.set(key, state);
    const { budget, totalSpent } = state;
    if (!budget || budget.limit <= 0) return;

    const percentNow = (totalSpent / budget.limit) * 100;
    const percentBefore = ((totalSpent - expense.amount) / budget.limit) * 100;
    const crossed = [100, 80].find(t => percentBefore < t && percentNow >= t);

    if (crossed) {
      const names = await this.categoriesService.namesForUser(userId);
      await this.notificationsService.sendBudgetAlert(userId, names.name(categoryId) ?? categoryId, percentNow);
    }
  }

  /** The budget that applies to a category this month and what is spent of it. */
  private async budgetState(userId: string, month: string, categoryId: string): Promise<{ budget?: Budget; totalSpent: number }> {
    const budgets = await this.budgetsRepository.find({
      where: [
        { userId, month, category: categoryId, isDeleted: false },
        { userId, month: 'all', category: categoryId, isDeleted: false },
      ],
    });
    const budget = budgets.find(b => b.month === month) ?? budgets[0];
    if (!budget || budget.limit <= 0) return { budget, totalSpent: 0 };

    const { start, end } = istMonthRange(month);
    const expenses = await this.expensesRepository.find({
      where: [
        { userId, categoryId, isDeleted: false, date: Between(start, new Date(end.getTime() - 1)) },
        { userId, categoryId: Like(`${categoryId}.%`), isDeleted: false, date: Between(start, new Date(end.getTime() - 1)) },
      ],
    });
    return { budget, totalSpent: expenses.filter(isPersonalSpend).reduce((sum, exp) => sum + exp.amount, 0) };
  }
}
