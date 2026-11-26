import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { SessionGuard, CsrfGuard } from './auth/auth.guard';
import { DbService } from './db/db.service';

@Module({
  controllers: [AuthController],
  providers: [DbService, AuthService, { provide: APP_GUARD, useClass: SessionGuard }, { provide: APP_GUARD, useClass: CsrfGuard }],
})
export class AppModule {}
