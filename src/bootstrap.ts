import { ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { NextFunction, Request, Response } from 'express';

const isProduction = (env: NodeJS.ProcessEnv) => env.NODE_ENV === 'production';

/** Comma-separated CORS_ORIGINS, e.g. "https://app.example.com,http://localhost:3100". */
export function corsOrigins(env: NodeJS.ProcessEnv): string[] | true {
  const list = (env.CORS_ORIGINS ?? '').split(',').map((o) => o.trim().replace(/\/+$/, '')).filter(Boolean);
  return list.length ? list : true;
}

/** Everything main.ts sets on the app, kept apart so tests run the same setup. */
export function configureApp(app: NestExpressApplication, env: NodeJS.ProcessEnv = process.env) {
  app.disable('x-powered-by');
  // One reverse proxy sits in front of the API. Without this every request seems
  // to come from the proxy, so all users would share one rate limit.
  app.set('trust proxy', Number(env.TRUST_PROXY ?? 1));

  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (isProduction(env)) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    next();
  });

  // Requests carry a bearer token, never cookies, so credentials stay off.
  app.enableCors({
    origin: corsOrigins(env),
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    allowedHeaders: ['Authorization', 'Content-Type', 'Accept', 'X-Requested-With'],
    maxAge: 600,
  });

  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));
  app.enableShutdownHooks();

  // API docs are for development; set ENABLE_SWAGGER=true to serve them in production.
  if (!isProduction(env) || env.ENABLE_SWAGGER === 'true') {
    const config = new DocumentBuilder()
      .setTitle('Fiscora API')
      .setDescription('Personal finance API for Indian users')
      .setVersion('1.0')
      .addBearerAuth(
        { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', name: 'JWT', description: 'Firebase ID token', in: 'header' },
        'bearer', // matches @ApiBearerAuth('bearer')
      )
      .build();
    SwaggerModule.setup('api', app, SwaggerModule.createDocument(app, config));
  }
}
