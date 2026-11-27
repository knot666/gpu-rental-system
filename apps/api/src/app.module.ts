import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { SessionGuard, CsrfGuard } from './auth/auth.guard';
import { DbService } from './db/db.service';
import { WalletController } from './wallet/wallet.controller';
import { WalletService } from './wallet/wallet.service';
import { CatalogController } from './catalog/catalog.controller';
import { CatalogService } from './catalog/catalog.service';

@Module({
  controllers: [AuthController, WalletController, CatalogController],
  providers: [DbService, AuthService, WalletService, CatalogService, { provide: APP_GUARD, useClass: SessionGuard }, { provide: APP_GUARD, useClass: CsrfGuard }],
})
export class AppModule {}
