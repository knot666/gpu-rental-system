import { Body, Controller, Get, Headers, Param, Post, Query, Req } from '@nestjs/common';
import type { AuthRequest } from '../auth/auth.guard';
import { RentalService } from './rental.service';
@Controller('api/v1/student/rentals')
export class RentalController {
  constructor(private readonly rental: RentalService) {}
  @Get('retention-notices') retentionNotices(@Req() req:AuthRequest) {
    return this.rental.retentionNotices(req.identity!);
  }
  @Get('instance/:id') retentionInstance(@Req() req:AuthRequest,@Param('id') id:string) {
    return this.rental.retentionInstance(req.identity!,id);
  }
  @Get('delete-result') deleteResult(@Req() req:AuthRequest,@Query('key') key:string) {
    return this.rental.deleteResult(req.identity!,key);
  }
  @Post(':id/delete-retained') deleteRetained(@Req() req:AuthRequest,@Param('id') id:string,
    @Body() body:unknown,@Headers('idempotency-key') key:string) {
    return this.rental.deleteRetained(req.identity!,id,body,key);
  }
  @Get('quote/:serverId') quote(@Req() req: AuthRequest,@Param('serverId') server: string,@Query() query: Record<string,string>) {
    return this.rental.quote(req.identity!,server,query);
  }
  @Get('purchase-result') result(@Req() req: AuthRequest,@Query('key') key: string) {
    return this.rental.purchaseResult(req.identity!,key);
  }
  @Get('restore-result') restoreResult(@Req() req: AuthRequest,@Query('key') key:string) {
    return this.rental.restoreResult(req.identity!,key);
  }
  @Get('restore-quote/:instanceId') restoreQuote(@Req() req: AuthRequest,@Param('instanceId') instanceId:string,@Query() query:Record<string,string>) {
    return this.rental.restoreQuote(req.identity!,instanceId,query);
  }
  @Post(':id/restore') restore(@Req() req: AuthRequest,@Param('id') id:string,@Body() body:unknown,@Headers('idempotency-key') key:string) {
    return this.rental.restore(req.identity!,id,body,key);
  }
  @Get('end-result') endResult(@Req() req: AuthRequest,@Query('key') key: string) {
    return this.rental.endResult(req.identity!,key);
  }
  @Post() purchase(@Req() req: AuthRequest,@Body() body: unknown,@Headers('idempotency-key') key: string) {
    return this.rental.purchase(req.identity!,body,key);
  }
  @Get() list(@Req() req: AuthRequest) { return this.rental.list(req.identity!); }
  @Get(':id') detail(@Req() req: AuthRequest,@Param('id') id: string) { return this.rental.list(req.identity!,id); }
  @Post(':id/runtime') switchRuntime(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown, @Headers('idempotency-key') key: string) {
    return this.rental.switchRuntime(req.identity!, id, body, key);
  }
  @Get(':id/end-quote') dailyEndQuote(@Req() req: AuthRequest, @Param('id') id: string) {
    return this.rental.dailyEndQuote(req.identity!, id);
  }
  @Post(':id/end') end(@Req() req: AuthRequest,@Param('id') id: string,@Body() body: unknown,@Headers('idempotency-key') key: string) {
    return this.rental.end(req.identity!,id,body,key);
  }
}
@Controller('api/v1/admin/rental-incidents')
export class RentalIncidentController {
  constructor(private readonly rental: RentalService) {}
  @Get('retention') retention(@Req() req:AuthRequest) { return this.rental.retentionFailures(req.identity!); }
  @Get() list(@Req() req: AuthRequest) { return this.rental.incidents(req.identity!); }
  @Post(':id/ack') ack(@Req() req: AuthRequest,@Param('id') id:string,@Body() body:{reason?:unknown}) {
    return this.rental.incidentAction(req.identity!,id,'ack',body);
  }
  @Post(':id/retry') retry(@Req() req: AuthRequest,@Param('id') id:string,@Body() body:{reason?:unknown}) {
    return this.rental.incidentAction(req.identity!,id,'retry',body);
  }
}
