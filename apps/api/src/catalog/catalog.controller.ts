import { Controller, Get, Param, Req } from '@nestjs/common';
import type { AuthRequest } from '../auth/auth.guard';
import { CatalogService } from './catalog.service';
@Controller('api/v1')
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}
  @Get('student/market/servers') list(@Req() request: AuthRequest) { return this.catalog.servers(request.identity!); }
  @Get('student/market/servers/:id') detail(@Req() request: AuthRequest, @Param('id') id: string) { return this.catalog.servers(request.identity!, id); }
  @Get('student/market/me') mine(@Req() request: AuthRequest) { return this.catalog.mine(request.identity!, request.identity!.id); }
  @Get('student/market/users/:ownerId') owned(@Req() request: AuthRequest, @Param('ownerId') ownerId: string) { return this.catalog.mine(request.identity!, ownerId); }
}
