import { ValidateIf, IsEnum, IsNumber, IsOptional, IsString, Min, IsDateString, IsBoolean, IsInt, Max, IsArray, ValidateNested } from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { LoanRepaymentDto } from './loan-repayment.dto';
import { LoanType, LoanStatus } from '../../database/enums';

export class UpdateLoanDto {
  @IsOptional()
  @IsEnum(LoanType)
  type?: LoanType;

  @IsOptional()
  @IsString()
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  name?: string;

  @ValidateIf((_o, v) => v !== undefined) // null is refused, not ignored
  @IsNumber()
  @Min(0.01)
  principal?: number;

  /** Annual interest rate in percent. */
  @IsOptional()
  @IsNumber()
  @Min(0)
  interestRate?: number;

  @ValidateIf((_o, v) => v !== undefined) // null is refused, not ignored
  @IsNumber()
  @Min(0.01)
  total?: number;

  @IsOptional()
  @IsDateString()
  repaymentDate?: string;

  @IsOptional()
  @IsEnum(LoanStatus)
  status?: LoanStatus;

  @IsOptional()
  @IsString()
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  notes?: string;

  /** The day the loan started, when it is not today; interest without EMIs counts from here. */
  @IsOptional()
  @IsDateString()
  createdAt?: string;

  @IsOptional()
  @IsBoolean()
  isEmi?: boolean;

  @IsOptional()
  @IsNumber()
  @Min(0)
  emiAmount?: number | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(600)
  tenureMonths?: number | null;

  @IsOptional()
  @IsDateString()
  emiStartDate?: string | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(31)
  emiDayOfMonth?: number | null;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => LoanRepaymentDto)
  repayments?: LoanRepaymentDto[];
}
