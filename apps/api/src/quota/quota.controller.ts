import { Body, Controller, Get, Headers, Param, Post, Query, Req } from '@nestjs/common';
import type { AuthRequest } from '../auth/auth.guard';
import { AuthError } from '../auth/auth.service';
import { QuotaService } from './quota.service';
@Controller('api/v1/quota')
export class QuotaController {
  constructor(private readonly quota: QuotaService) {}
  @Get('current') current(@Req() req: AuthRequest) { return this.quota.current(req.identity!); }
  @Get('requests') list(@Req() req: AuthRequest,@Query('cursor') cursor?: string) { return this.quota.ownRequests(req.identity!,cursor); }
  @Get('requests/:id') one(@Req() req: AuthRequest,@Param('id') id: string) { return this.quota.ownRequest(req.identity!,id); }
  @Post('requests') apply(@Req() req: AuthRequest,@Body() body: unknown,@Headers('idempotency-key') key: unknown) {
    return this.quota.command(req.identity!,'apply',null,body,key,req.requestId);
  }
  @Post('requests/:id/withdraw') withdraw(@Req() req: AuthRequest,@Param('id') id: string,@Body() body: unknown,@Headers('idempotency-key') key: unknown) {
    return this.quota.command(req.identity!,'withdraw',id,body,key,req.requestId);
  }
}
@Controller('api/v1/admin/quota')
export class QuotaAdminController {
  constructor(private readonly quota: QuotaService) {}
  @Get('requests') list(@Req() req: AuthRequest,@Query('cursor') cursor?: string) { return this.quota.adminRequests(req.identity!,cursor); }
  @Get('requests/:id') one(@Req() req: AuthRequest,@Param('id') id: string) { return this.quota.adminRequest(req.identity!,id); }
  @Post('requests/:id/decisions') decide(@Req() req: AuthRequest,@Param('id') id: string,@Body() body: unknown,@Headers('idempotency-key') key: unknown) {
    if (!body || typeof body !== 'object' || Array.isArray(body) || !['approve','reject'].includes((body as Record<string,unknown>).decision as string) ||
      Object.keys(body).sort().join(',') !== 'decision,reason') throw new AuthError(400,'INVALID_INPUT','审批请求无效');
    const { decision,reason } = body as {decision: 'approve'|'reject';reason: unknown};
    return this.quota.command(req.identity!,decision,id,{reason},key,req.requestId);
  }
}
