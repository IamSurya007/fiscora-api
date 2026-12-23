import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { configureApp, corsOrigins } from './bootstrap';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  configureApp(app);

  const logger = new Logger('Bootstrap');
  if (process.env.NODE_ENV === 'production' && corsOrigins(process.env) === true) {
    logger.warn('CORS_ORIGINS is not set: any website may call this API from a browser.');
  }

  const port = process.env.PORT ?? 3000;
  await app.listen(port);
  logger.log(`Listening on port ${port}`);
}
void bootstrap();
