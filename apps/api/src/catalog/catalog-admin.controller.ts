import { Body, Controller, Get, Headers, Param, Post, Req } from '@nestjs/common';
import type { AuthRequest } from '../auth/auth.guard';
import { CatalogAdminService } from './catalog-admin.service';
@Controller('api/v1/admin/catalog')
export class CatalogAdminController {
  constructor(private readonly catalog: CatalogAdminService) {}
  @Get('servers') list(@Req() request: AuthRequest) { return this.catalog.list(request.identity!); }
  @Post('servers/:id/commands') update(@Req() request: AuthRequest, @Param('id') id: string,
    @Body() body: unknown, @Headers('idempotency-key') key: unknown) {
    return this.catalog.update(request.identity!, id, body, key, request.requestId);
  }
  @Post('notices/:id/retry') retry(@Req() request: AuthRequest, @Param('id') id: string,
    @Body() body: unknown, @Headers('idempotency-key') key: unknown) {
    return this.catalog.retryNotice(request.identity!, id, body, key, request.requestId);
  }
}
@Controller('api/v1/student/notices')
export class CatalogPriceNoticeController {
  constructor(private readonly catalog: CatalogAdminService) {}
  @Get() mine(@Req() request: AuthRequest) { return this.catalog.ownNotices(request.identity!,request.identity!.id); }
  @Get('users/:ownerId') owned(@Req() request: AuthRequest, @Param('ownerId') ownerId: string) {
    return this.catalog.ownNotices(request.identity!,ownerId);
  }
}
