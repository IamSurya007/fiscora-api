import { IsEnum, IsNotEmpty, IsNumber, IsOptional, IsString, MaxLength, Min, IsInt, Max, IsIn } from 'class-validator';
import { Transform } from 'class-transformer';
import { AccountType } from '../../database/enums';
import { IsClientId } from '../../utils/create-once';

export class CreateAccountDto {
  @IsClientId()
  clientId?: string;

  @IsOptional()
  @IsString()
  id?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  name: string;

  @IsEnum(AccountType)
  @IsOptional()
  type?: AccountType | string;

  @IsOptional()
  @IsNumber()
  currentBalance?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  creditLimit?: number;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  accountNumberLast4?: string;

  @IsOptional()
  @IsNumber()
  colorValue?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(31)
  statementDay?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(31)
  dueDay?: number;

  /** 'personal' (default), 'business' or 'mixed'. */
  @IsOptional()
  @IsIn(['personal', 'business', 'mixed'])
  ownership?: 'personal' | 'business' | 'mixed';
}
