import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { DataSource } from 'typeorm';
import { Public } from './auth/public.decorator';

@Public()
@SkipThrottle()
@Controller()
export class AppController {
  constructor(private readonly dataSource: DataSource) {}

  @Get()
  root() {
    return { name: 'Fiscora API' };
  }

  /** For uptime checks: 200 when the API can reach its database, else 503. */
  @Get('health')
  async health() {
    try {
      await this.dataSource.query('SELECT 1');
    } catch {
      throw new ServiceUnavailableException({ status: 'unavailable' });
    }
    return { status: 'ok' };
  }
}
