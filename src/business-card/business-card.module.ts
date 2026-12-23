import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BusinessProfile } from '../business-ledger/entities/business-profile.entity';
import { User } from '../database/entities/user.entity';
import { BusinessCardController, PublicCardController } from './business-card.controller';
import { BusinessCardService } from './business-card.service';
import { BusinessCard } from './entities/business-card.entity';

@Module({
  imports: [TypeOrmModule.forFeature([BusinessCard, BusinessProfile, User])],
  providers: [BusinessCardService],
  controllers: [BusinessCardController, PublicCardController],
})
export class BusinessCardModule {}
