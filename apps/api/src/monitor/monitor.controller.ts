import { Controller, Get, Param, Req } from '@nestjs/common';
import type { AuthRequest } from '../auth/auth.guard';
import { MonitorService } from './monitor.service';

@Controller('api/v1/student/rentals')
export class MonitorController {
  constructor(private readonly monitor: MonitorService) {}
  @Get(':id/monitor') read(@Req() request: AuthRequest, @Param('id') id: string) {
    return this.monitor.read(request.identity!, id);
  }
}
@Controller('api/v1/admin/monitor-alerts')
export class MonitorAlertController {
  constructor(private readonly monitor: MonitorService) {}
  @Get() list(@Req() request: AuthRequest) { return this.monitor.alerts(request.identity!); }
}
