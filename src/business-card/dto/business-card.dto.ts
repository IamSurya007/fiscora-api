import { Transform } from 'class-transformer';
import { IsBoolean, IsEmail, IsIn, IsOptional, IsString, IsUrl, Matches, MaxLength } from 'class-validator';
import { CARD_THEMES, type CardTheme } from '../entities/business-card.entity';

/** Trims; an empty string clears the field. */
const clean = (map: (s: string) => string = (s) => s) =>
  Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? map(value.trim()) || null : value));

/** "shop.in" -> "https://shop.in"; anything with its own scheme is left for IsUrl to judge. */
export const withScheme = (s: string) => (s && !/^[a-z][a-z0-9+.-]*:/i.test(s) ? `https://${s}` : s);

export class BusinessCardDto {
  @IsOptional() @clean() @IsString() @MaxLength(80)
  name?: string | null;

  @IsOptional() @clean() @IsString() @MaxLength(80)
  title?: string | null;

  @IsOptional() @clean() @IsString() @MaxLength(120)
  businessName?: string | null;

  @IsOptional() @clean() @IsString() @MaxLength(160)
  tagline?: string | null;

  @IsOptional() @clean() @IsString()
  phone?: string | null;

  @IsOptional() @clean((s) => s.toLowerCase()) @IsEmail({}, { message: 'Enter a valid email address' }) @MaxLength(160)
  email?: string | null;

  // Only http(s): the card page turns this into a link.
  @IsOptional() @clean(withScheme) @MaxLength(200)
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true }, { message: 'Enter a valid website address' })
  website?: string | null;

  @IsOptional() @clean() @IsString() @MaxLength(300)
  address?: string | null;

  @IsOptional() @clean() @MaxLength(100)
  @Matches(/^[a-zA-Z0-9._-]{2,64}@[a-zA-Z][a-zA-Z0-9]{1,32}$/, { message: 'Enter a valid UPI ID, like name@bank' })
  upiId?: string | null;

  @IsOptional() @clean((s) => s.toUpperCase())
  @Matches(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, { message: 'Enter a valid 15-character GSTIN' })
  gstin?: string | null;

  @IsOptional() @IsIn(CARD_THEMES)
  theme?: CardTheme;

  @IsOptional() @IsBoolean()
  isPublic?: boolean;
}
