import { Body, Controller, Get, Headers, Param, Post, Query, Req } from '@nestjs/common';
import { AuthRequest } from '../auth/auth.guard';
import { WalletService } from './wallet.service';

@Controller('api/v1')
export class WalletController {
  constructor(private readonly wallet: WalletService) {}
  @Get('wallet/me') balance(@Req() request: AuthRequest) { return this.wallet.balance(request.identity!, request.identity!.id); }
  @Get('wallet/me/records') ownRecords(@Req() request: AuthRequest, @Query('cursor') cursor?: string) { return this.wallet.ownRecords(request.identity!, cursor); }
  @Get('wallet/me/orders') orders(@Req() request: AuthRequest, @Query() query: Record<string, unknown>) {
    return this.wallet.orders(request.identity!, query);
  }
  @Get('wallet/me/orders/:id') order(@Req() request: AuthRequest, @Param('id') id: string) {
    return this.wallet.order(request.identity!, id);
  }
  @Get('wallet/me/reservation-events') reservationEvents(@Req() request: AuthRequest) { return this.wallet.reservationEvents(request.identity!); }
  @Get('wallet/users/:ownerId') ownedBalance(@Req() request: AuthRequest, @Param('ownerId') ownerId: string) {
    return this.wallet.balance(request.identity!, ownerId);
  }
  @Get('admin/wallet/records') records(@Req() request: AuthRequest, @Query('cursor') cursor?: string) { return this.wallet.records(request.identity!, cursor); }
  @Get('admin/wallet/recipients') recipients(@Req() request: AuthRequest, @Query('search') search?: string) { return this.wallet.recipients(request.identity!, search); }
  @Post('admin/wallet/grants') grant(@Req() request: AuthRequest, @Body() body: unknown, @Headers('idempotency-key') key: unknown) {
    return this.wallet.post(request.identity!, body, key, request.requestId, 'initial_grant');
  }
  @Post('admin/wallet/reversals') reverse(@Req() request: AuthRequest, @Body() body: unknown, @Headers('idempotency-key') key: unknown) {
    return this.wallet.post(request.identity!, body, key, request.requestId, 'reversal');
  }
}
