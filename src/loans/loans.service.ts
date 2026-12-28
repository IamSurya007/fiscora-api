import { Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, Not } from 'typeorm';
import { Loan } from '../database/entities/loan.entity';
import { CreateLoanDto } from './dto/create-loan.dto';
import { UpdateLoanDto } from './dto/update-loan.dto';
import { LoanType, LoanStatus } from '../database/enums';
import { AddLoanRepaymentDto } from './dto/loan-repayment.dto';
import { nextDueRow, normalizeRepayments, outstanding, toDateOnly } from './emi';
import { randomUUID } from 'crypto';
import { createOnce, lockUserRecords } from '../utils/create-once';
import { istDateOf, istDaysUntil, toPaise } from '../utils/ledger';

/**
 * After the repayment log changes: fully repaid -> PAID; a PAID loan that
 * now has money outstanding (a repayment was removed) goes back to ACTIVE.
 */
export function statusAfterRepayments(loan: Loan): LoanStatus {
  const left = outstanding(loan);
  if (left <= 0) return LoanStatus.PAID;
  if (loan.status === LoanStatus.PAID) return LoanStatus.ACTIVE;
  return loan.status;
}

@Injectable()
export class LoansService {
  constructor(
    @InjectRepository(Loan)
    private readonly loansRepository: Repository<Loan>,
  ) {}

  async create(userId: string, dto: CreateLoanDto): Promise<Loan> {
    const loan = this.loansRepository.create({
      ...dto,
      userId,
      repaymentDate: dto.repaymentDate ? new Date(dto.repaymentDate) : null,
      createdAt: dto.createdAt ? new Date(dto.createdAt) : undefined,
      isEmi: dto.isEmi ?? false,
      emiStartDate: dto.emiStartDate ? toDateOnly(dto.emiStartDate) : null,
      repayments: normalizeRepayments(dto.repayments),
    });
    if (loan.repayments?.length) loan.status = statusAfterRepayments(loan);
    const { record } = await createOnce(this.loansRepository, 'loan', userId, dto.clientId, (m) => m.save(loan));
    return record;
  }

  async findAll(userId: string, type?: LoanType, status?: LoanStatus): Promise<Loan[]> {
    const where: any = { userId, isDeleted: false };
    if (type) {
      where.type = type;
    }
    if (status) {
      where.status = status;
    }
    return this.loansRepository.find({
      where,
      order: { createdAt: 'DESC' },
    });
  }

  async findOne(userId: string, id: string): Promise<Loan> {
    const loan = await this.findOwned(userId, id);
    if (loan.isDeleted) throw new NotFoundException('Loan not found');
    return loan;
  }

  /** The user's loan, also when it is already deleted. */
  private async findOwned(userId: string, id: string, repo = this.loansRepository): Promise<Loan> {
    const loan = await repo.findOne({ where: { id } });
    if (!loan) {
      throw new NotFoundException('Loan not found');
    }
    if (loan.userId !== userId) {
      throw new ForbiddenException("You cannot access another user's loan");
    }
    return loan;
  }

  async update(userId: string, id: string, dto: UpdateLoanDto): Promise<Loan> {
    const loan = await this.findOne(userId, id);

    if (dto.type !== undefined) loan.type = dto.type;
    if (dto.name !== undefined) loan.name = dto.name;
    if (dto.principal !== undefined) loan.principal = dto.principal;
    if (dto.total !== undefined) loan.total = dto.total;
    if (dto.repaymentDate !== undefined) {
      loan.repaymentDate = dto.repaymentDate ? new Date(dto.repaymentDate) : null;
    }
    if (dto.createdAt) loan.createdAt = new Date(dto.createdAt);
    if (dto.status !== undefined) loan.status = dto.status;
    if (dto.notes !== undefined) loan.notes = dto.notes;
    if (dto.interestRate !== undefined) loan.interestRate = dto.interestRate;
    if (dto.isEmi !== undefined) loan.isEmi = dto.isEmi;
    if (dto.emiAmount !== undefined) loan.emiAmount = dto.emiAmount;
    if (dto.tenureMonths !== undefined) loan.tenureMonths = dto.tenureMonths;
    if (dto.emiStartDate !== undefined) {
      loan.emiStartDate = dto.emiStartDate ? toDateOnly(dto.emiStartDate) : null;
    }
    if (dto.emiDayOfMonth !== undefined) loan.emiDayOfMonth = dto.emiDayOfMonth;
    if (dto.repayments !== undefined) {
      loan.repayments = normalizeRepayments(dto.repayments);
      // An explicit status in the same request wins.
      if (dto.status === undefined) loan.status = statusAfterRepayments(loan);
    }
    // Bump the version so offline clients accept this edit on their next pull.
    loan.version = (loan.version || 1) + 1;

    return this.loansRepository.save(loan);
  }

  /**
   * Appends one repayment to the loan's log and updates its status. Sending
   * the same repayment id again changes nothing, and two repayments logged at
   * once are both kept.
   */
  async addRepayment(userId: string, id: string, dto: AddLoanRepaymentDto): Promise<Loan> {
    return this.loansRepository.manager.transaction(async (m) => {
      await lockUserRecords(m, userId, 'loan');
      const loan = await this.findOwned(userId, id, m.getRepository(Loan));
      if (loan.isDeleted) throw new NotFoundException('Loan not found');
      const log = normalizeRepayments(loan.repayments);
      if (dto.id && log.some((r) => r.id === dto.id)) return loan;
      loan.repayments = [...log, ...normalizeRepayments([{ ...dto, id: dto.id || randomUUID() }])];
      loan.status = statusAfterRepayments(loan);
      loan.version = (loan.version || 1) + 1;
      return m.save(loan);
    });
  }

  async remove(userId: string, id: string): Promise<void> {
    const loan = await this.findOwned(userId, id);
    if (loan.isDeleted) return;
    // Soft delete so the mobile app receives a tombstone on its next pull.
    loan.isDeleted = true;
    loan.version = (loan.version || 1) + 1;
    await this.loansRepository.save(loan);
  }

  async getSummary(userId: string) {
    const activeLoans = await this.loansRepository.find({
      where: {
        userId,
        isDeleted: false,
        status: Not(LoanStatus.PAID),
      },
    });

    let totalOwed = 0;
    let totalToReceive = 0;
    const upcomingRepayments: any[] = [];

    for (const loan of activeLoans) {
      const left = Math.max(0, outstanding(loan));
      if (loan.type === LoanType.TAKEN) {
        totalOwed += left;
      } else if (loan.type === LoanType.GIVEN) {
        totalToReceive += left;
      }

      const nextEmi = loan.isEmi ? nextDueRow(loan) : null;
      if (nextEmi) {
        upcomingRepayments.push({
          id: loan.id,
          name: loan.name,
          total: nextEmi.emi,
          repaymentDate: nextEmi.dueDate,
          daysRemaining: istDaysUntil(nextEmi.dueDate),
          type: loan.type,
        });
      } else if (loan.repaymentDate) {
        const repaymentDate = istDateOf(loan.repaymentDate);
        upcomingRepayments.push({
          id: loan.id,
          name: loan.name,
          total: loan.total,
          repaymentDate,
          daysRemaining: istDaysUntil(repaymentDate),
          type: loan.type,
        });
      }
    }

    // Sort upcoming repayments by date ascending (closest repayment date first)
    upcomingRepayments.sort((a, b) => new Date(a.repaymentDate).getTime() - new Date(b.repaymentDate).getTime());

    return {
      totalOwed: toPaise(totalOwed),
      totalToReceive: toPaise(totalToReceive),
      netPosition: toPaise(totalToReceive - totalOwed),
      upcomingRepayments: upcomingRepayments.slice(0, 5), // return top 5
    };
  }
}
