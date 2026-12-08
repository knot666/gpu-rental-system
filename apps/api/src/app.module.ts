import { ReconciliationController } from './operations/reconciliation.controller';
import { EmergencyController } from './operations/emergency.controller';
import { AnalyticsController } from './operations/analytics.controller';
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
import { CatalogAdminController, CatalogPriceNoticeController } from './catalog/catalog-admin.controller';
import { CatalogAdminService } from './catalog/catalog-admin.service';
import { QuotaController, QuotaAdminController } from './quota/quota.controller';
import { QuotaService } from './quota/quota.service';
import { RentalController, RentalIncidentController } from './rental/rental.controller';
import { RentalService } from './rental/rental.service';
import { StudentTemplateController, AdminTemplateController } from './template/template.controller';
import { TemplateService } from './template/template.service';
import { ImageController, ImageQuotaController } from './image/image.controller';
import { ImageService } from './image/image.service';
import { MonitorAlertController, MonitorController } from './monitor/monitor.controller';
import { MonitorService } from './monitor/monitor.service';
import { AdminNoticeController, StudentNoticeController } from './notice/notice.controller';
import { NoticeService } from './notice/notice.service';

@Module({
  controllers: [AnalyticsController, EmergencyController, ReconciliationController, AuthController, WalletController, CatalogController, CatalogAdminController, CatalogPriceNoticeController, QuotaController, QuotaAdminController, RentalController, RentalIncidentController, StudentTemplateController, AdminTemplateController, ImageController, ImageQuotaController, MonitorController, MonitorAlertController, StudentNoticeController, AdminNoticeController],
  providers: [DbService, AuthService, WalletService, CatalogService, CatalogAdminService, QuotaService, RentalService, TemplateService, ImageService, MonitorService, NoticeService, { provide: APP_GUARD, useClass: SessionGuard }, { provide: APP_GUARD, useClass: CsrfGuard }],
})
export class AppModule {}


