import { ValidateIf, IsEnum, IsNumber, IsOptional, IsString, Min, IsDateString, IsInt } from 'class-validator';
import { Transform } from 'class-transformer';
import { InvestmentType } from '../../database/enums';

export class UpdateInvestmentDto {
  @IsOptional()
  @IsEnum(InvestmentType)
  type?: InvestmentType;

  @IsOptional()
  @IsString()
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  name?: string;

  @ValidateIf((_o, v) => v !== undefined) // null is refused, not ignored
  @IsNumber()
  @Min(0)
  monthlyAmount?: number;

  @ValidateIf((_o, v) => v !== undefined) // null is refused, not ignored
  @IsNumber()
  @Min(0)
  principal?: number;

  @ValidateIf((_o, v) => v !== undefined) // null is refused, not ignored
  @IsNumber()
  @Min(0)
  maturityAmount?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  durationMonths?: number;

  @IsOptional()
  @IsDateString()
  startDate?: string;

  @IsOptional()
  @IsDateString()
  maturityDate?: string;

  @IsOptional()
  @IsString()
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  institution?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  interestRate?: number;

  /** Latest current/market value, e.g. from a fund statement; null clears it. */
  @IsOptional()
  @IsNumber()
  @Min(0)
  currentValue?: number | null;
}
