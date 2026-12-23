import { NotFoundException } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppController } from './app.controller';
import { AuthGuard } from './auth/auth.guard';
import { FirebaseAdminService } from './auth/firebase-admin.service';
import { configureApp, corsOrigins } from './bootstrap';
import { BusinessCardController, PublicCardController } from './business-card/business-card.controller';
import { BusinessCardService } from './business-card/business-card.service';
import { UsersService } from './users/users.service';

/** The real guard, pipes, headers and routes over fake services (no database). */
describe('HTTP', () => {
  let app: NestExpressApplication;
  const query = jest.fn();
  const findOrCreate = jest.fn();
  const cards = {
    save: jest.fn(async (userId: string, dto: object) => ({ userId, ...dto })),
    getPublic: jest.fn(async (slug: string) => {
      if (slug !== 'good') throw new NotFoundException('Card not found');
      return { name: 'Asha' };
    }),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [AppController, BusinessCardController, PublicCardController],
      providers: [
        { provide: DataSource, useValue: { query } },
        { provide: BusinessCardService, useValue: cards },
        { provide: UsersService, useValue: { findOrCreateFromFirebase: findOrCreate } },
        {
          provide: FirebaseAdminService,
          useValue: {
            verifyToken: async (t: string) => {
              if (t !== 'valid') throw new Error('secret detail about the key');
              return { uid: 'u1' };
            },
          },
        },
        { provide: APP_GUARD, useClass: AuthGuard },
      ],
    }).compile();
    app = module.createNestApplication<NestExpressApplication>();
    configureApp(app, { NODE_ENV: 'production', CORS_ORIGINS: 'https://app.test, http://localhost:3100/' });
    await app.init();
  });
  beforeEach(() => {
    query.mockResolvedValue([]);
    findOrCreate.mockResolvedValue({ id: 'u1' });
  });
  afterAll(() => app.close());

  const http = () => request(app.getHttpServer());

  it('reports health with and without a database', async () => {
    await http().get('/health').expect(200, { status: 'ok' });
    query.mockRejectedValueOnce(new Error('down'));
    await http().get('/health').expect(503);
  });

  it('sets security headers, hides the docs, and limits CORS to the allow-list', async () => {
    const res = await http().get('/').set('Origin', 'https://app.test').expect(200);
    expect(res.headers).toMatchObject({ 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'access-control-allow-origin': 'https://app.test' });
    expect(res.headers['x-powered-by']).toBeUndefined();
    const other = await http().get('/').set('Origin', 'https://evil.test');
    expect(other.headers['access-control-allow-origin']).toBeUndefined();
    await http().get('/api').expect(404);
    expect(corsOrigins({})).toBe(true);
  });

  it('serves a published card without a token, uncached', async () => {
    const res = await http().get('/public/cards/good').expect(200, { name: 'Asha' });
    expect(res.headers['cache-control']).toBe('no-store');
    await http().get('/public/cards/other').expect(404);
  });

  it('keeps editing behind sign-in and drops unknown fields', async () => {
    await http().put('/business-card').send({ name: 'x' }).expect(401);
    const bad = await http().put('/business-card').set('Authorization', 'Bearer nope').send({}).expect(401);
    expect(JSON.stringify(bad.body)).not.toContain('secret detail');
    await http().put('/business-card').set('Authorization', 'Bearer valid')
      .send({ name: ' Asha ', userId: 'someone-else', slug: 'mine' }).expect(200, { userId: 'u1', name: 'Asha' });
    await http().put('/business-card').set('Authorization', 'Bearer valid').send({ website: 'javascript:alert(1)' }).expect(400);
  });

  it('does not answer 401 (which signs people out) when the database is down', async () => {
    findOrCreate.mockRejectedValueOnce(new Error('connection refused'));
    await http().put('/business-card').set('Authorization', 'Bearer valid').send({ name: 'x' }).expect(500);
  });
});
