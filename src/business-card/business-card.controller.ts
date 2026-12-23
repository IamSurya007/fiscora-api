import { Body, Controller, Get, Header, HttpCode, Param, Post, Put } from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../auth/current-user.decorator';
import { Public } from '../auth/public.decorator';
import { BusinessCardService } from './business-card.service';
import { BusinessCardDto } from './dto/business-card.dto';

@ApiBearerAuth('bearer')
@Controller('business-card')
export class BusinessCardController {
  constructor(private readonly service: BusinessCardService) {}

  @Get()
  get(@CurrentUser('uid') userId: string) {
    return this.service.get(userId);
  }

  @Put()
  save(@CurrentUser('uid') userId: string, @Body() dto: BusinessCardDto) {
    return this.service.save(userId, dto);
  }

  @Post('reset-link')
  @HttpCode(200)
  resetLink(@CurrentUser('uid') userId: string) {
    return this.service.resetLink(userId);
  }
}

/** Cards their owners chose to publish; no sign-in needed. */
@Controller('public/cards')
export class PublicCardController {
  constructor(private readonly service: BusinessCardService) {}

  // The web app's server renders these pages, so many visitors share its address.
  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 600 } })
  @Header('Cache-Control', 'no-store')
  @Get(':slug')
  get(@Param('slug') slug: string) {
    return this.service.getPublic(slug);
  }
}
