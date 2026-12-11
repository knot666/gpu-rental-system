import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import type { AuthRequest } from '../auth/auth.guard';
import { NoticeService } from './notice.service';

@Controller('api/v1/student/notification-center')
export class StudentNoticeController {
  constructor(private readonly notices: NoticeService) {}
  @Get() list(@Req() req: AuthRequest, @Query('after') after?: string) { return this.notices.list(req.identity!, 'student', after); }
  @Get('unread-count') unreadCount(@Req() req: AuthRequest) { return this.notices.unreadCount(req.identity!, 'student'); }
  @Get(':id') detail(@Req() req: AuthRequest, @Param('id') id: string) { return this.notices.detail(req.identity!, 'student', id); }
  @Post(':id/read') read(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.notices.read(req.identity!, 'student', id, body);
  }
}

@Controller('api/v1/admin/notification-center')
export class AdminNoticeController {
  constructor(private readonly notices: NoticeService) {}
  @Get() list(@Req() req: AuthRequest, @Query('after') after?: string) { return this.notices.list(req.identity!, 'admin', after); }
  @Get('unread-count') unreadCount(@Req() req: AuthRequest) { return this.notices.unreadCount(req.identity!, 'admin'); }
  @Get('failures') failures(@Req() req: AuthRequest) { return this.notices.failures(req.identity!); }
  @Get(':id') detail(@Req() req: AuthRequest, @Param('id') id: string) { return this.notices.detail(req.identity!, 'admin', id); }
  @Post(':id/read') read(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.notices.read(req.identity!, 'admin', id, body);
  }
}
