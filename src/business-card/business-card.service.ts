import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomBytes } from 'crypto';
import { Repository } from 'typeorm';
import { BusinessProfile } from '../business-ledger/entities/business-profile.entity';
import { normalizeIndianMobile } from '../business-ledger/ledger';
import { User } from '../database/entities/user.entity';
import { BusinessCardDto } from './dto/business-card.dto';
import { BusinessCard } from './entities/business-card.entity';

const TEXT_FIELDS = ['name', 'title', 'businessName', 'tagline', 'email', 'website', 'address', 'upiId', 'gstin'] as const;

/** 96 random bits: the link can't be guessed or listed. */
export const newSlug = () => randomBytes(12).toString('base64url');

/** The fields anyone with the link may see. Never the user id or account email. */
export function publicCard(c: BusinessCard) {
  const { name, title, businessName, tagline, phone, email, website, address, upiId, gstin, theme } = c;
  return { name, title, businessName, tagline, phone, email, website, address, upiId, gstin, theme };
}

/** Where the web app shows a published card; null when WEB_APP_URL is not set. */
export const cardUrl = (slug: string | null, base = process.env.WEB_APP_URL) =>
  slug && base ? `${base.trim().replace(/\/+$/, '')}/c/${slug}` : null;

/** What the owner sees and edits. */
const ownCard = (c: BusinessCard, saved: boolean) => ({
  ...publicCard(c),
  slug: c.slug ?? null,
  isPublic: c.isPublic,
  url: c.isPublic ? cardUrl(c.slug ?? null) : null,
  saved,
});

@Injectable()
export class BusinessCardService {
  constructor(
    @InjectRepository(BusinessCard) private readonly cards: Repository<BusinessCard>,
    @InjectRepository(BusinessProfile) private readonly profiles: Repository<BusinessProfile>,
    @InjectRepository(User) private readonly users: Repository<User>,
  ) {}

  /** The saved card, or a private draft filled in from the business profile. */
  async get(userId: string) {
    const card = await this.cards.findOne({ where: { userId } });
    return card ? ownCard(card, true) : ownCard(await this.draft(userId), false);
  }

  private async draft(userId: string): Promise<BusinessCard> {
    const [profile, user] = await Promise.all([
      this.profiles.findOne({ where: { userId } }),
      this.users.findOne({ where: { id: userId } }),
    ]);
    return this.cards.create({
      userId,
      name: user?.name?.slice(0, 80) || null,
      title: null,
      businessName: profile?.businessName ?? null,
      tagline: null,
      phone: profile?.phone ?? null,
      email: null,
      website: null,
      address: profile?.address?.slice(0, 300) ?? null,
      upiId: null,
      gstin: profile?.gstin ?? null,
      theme: 'navy',
      slug: null,
      isPublic: false,
    });
  }

  async save(userId: string, dto: BusinessCardDto) {
    const card = (await this.cards.findOne({ where: { userId } })) ?? (await this.draft(userId));
    for (const f of TEXT_FIELDS) if (dto[f] !== undefined) card[f] = dto[f] ?? null;
    if (dto.phone !== undefined) {
      const phone = dto.phone ? normalizeIndianMobile(dto.phone) : null;
      if (dto.phone && !phone) throw new BadRequestException('Enter a valid Indian mobile number');
      card.phone = phone;
    }
    if (dto.theme) card.theme = dto.theme;
    if (dto.isPublic !== undefined) card.isPublic = dto.isPublic;

    if (!card.name && !card.businessName) {
      throw new BadRequestException('Add your name or business name');
    }
    if (card.isPublic && !card.slug) card.slug = newSlug();
    return ownCard(await this.cards.save(card), true);
  }

  /** Replaces the link; the old one (and QR codes printed with it) stop working. */
  async resetLink(userId: string) {
    const card = await this.cards.findOne({ where: { userId } });
    if (!card) throw new NotFoundException('Save your card first');
    card.slug = newSlug();
    return ownCard(await this.cards.save(card), true);
  }

  async getPublic(slug: string) {
    const card = /^[A-Za-z0-9_-]{16}$/.test(slug)
      ? await this.cards.findOne({ where: { slug, isPublic: true } })
      : null;
    // The same answer for "never existed" and "turned off".
    if (!card) throw new NotFoundException('Card not found');
    return publicCard(card);
  }
}
