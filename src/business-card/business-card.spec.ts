import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { BusinessCardService, cardUrl } from './business-card.service';
import { BusinessCardDto } from './dto/business-card.dto';
import { BusinessCard } from './entities/business-card.entity';

function setup(profile: object | null = null) {
  const rows = new Map<string, BusinessCard>();
  const cards = {
    create: (x: object) => ({ ...x }),
    save: async (c: BusinessCard) => (rows.set(c.userId, { ...c }), c),
    findOne: async ({ where }: { where: Partial<BusinessCard> }) => {
      const hit = [...rows.values()].find((r) =>
        Object.entries(where).every(([k, v]) => r[k as keyof BusinessCard] === v),
      );
      return hit ? { ...hit } : null;
    },
  };
  const service = new BusinessCardService(
    cards as any,
    { findOne: async () => profile } as any,
    { findOne: async () => ({ id: 'u1', name: 'Asha Rao', email: 'private@login.test' }) } as any,
  );
  return { service, rows };
}

const check = async (body: object) => {
  const dto = plainToInstance(BusinessCardDto, body);
  return { dto, errors: (await validate(dto)).map((e) => e.property) };
};

describe('business card', () => {
  it('drafts from the business profile without exposing the sign-in email', async () => {
    const { service, rows } = setup({ businessName: 'Rao Traders', phone: '9876543210', address: 'Hubli', gstin: null });
    const card = await service.get('u1');
    expect(card).toMatchObject({ name: 'Asha Rao', businessName: 'Rao Traders', phone: '9876543210', email: null, isPublic: false, saved: false });
    expect(rows.size).toBe(0);
  });

  it('is private until published, and only shows card fields', async () => {
    const { service } = setup();
    const saved = await service.save('u1', { name: 'Asha', phone: '+91 98765 43210' });
    expect(saved).toMatchObject({ slug: null, phone: '9876543210', isPublic: false });

    const { slug } = await service.save('u1', { isPublic: true });
    expect(slug).toMatch(/^[A-Za-z0-9_-]{16}$/);
    const shown = await service.getPublic(slug!);
    expect(shown.name).toBe('Asha');
    expect(Object.keys(shown)).not.toEqual(expect.arrayContaining(['userId']));
    expect(shown).not.toHaveProperty('isPublic');

    await service.save('u1', { isPublic: false });
    await expect(service.getPublic(slug!)).rejects.toThrow('Card not found');
    // Publishing again keeps the link people already have.
    expect((await service.save('u1', { isPublic: true })).slug).toBe(slug);
  });

  it('builds the link from WEB_APP_URL', () => {
    expect(cardUrl('abc', 'https://app.test/')).toBe('https://app.test/c/abc');
    expect(cardUrl('abc', undefined)).toBeNull();
    expect(cardUrl(null, 'https://app.test')).toBeNull();
  });

  it('kills the old link on reset', async () => {
    const { service } = setup();
    const { slug } = await service.save('u1', { name: 'Asha', isPublic: true });
    const next = await service.resetLink('u1');
    expect(next.slug).not.toBe(slug);
    await expect(service.getPublic(slug!)).rejects.toThrow('Card not found');
    await expect(service.getPublic(next.slug!)).resolves.toBeDefined();
  });

  it('rejects an empty card and a bad phone', async () => {
    const { service } = setup();
    await expect(service.save('u1', { name: null })).rejects.toThrow('name or business name');
    await expect(service.save('u1', { phone: '12345' })).rejects.toThrow('mobile number');
  });

  it('validates and normalises input', async () => {
    const ok = await check({ website: ' shop.in ', email: 'Me@Shop.in', upiId: 'asha@okhdfc', gstin: '29abcde1234f1z5', title: ' ' });
    expect(ok.errors).toEqual([]);
    expect(ok.dto).toMatchObject({ website: 'https://shop.in', email: 'me@shop.in', gstin: '29ABCDE1234F1Z5', title: null });

    expect((await check({ website: 'javascript:alert(1)' })).errors).toEqual(['website']);
    expect((await check({ website: 'data:text/html,x' })).errors).toEqual(['website']);
    expect((await check({ email: 'nope', upiId: 'a b', theme: 'pink', name: 'x'.repeat(81) })).errors.sort()).toEqual(['email', 'name', 'theme', 'upiId']);
  });
});
