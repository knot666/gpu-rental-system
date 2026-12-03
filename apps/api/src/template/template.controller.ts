import { Body, Controller, Get, Headers, Post, Req } from '@nestjs/common';
import type { AuthRequest } from '../auth/auth.guard';
import { TemplateService } from './template.service';

@Controller('api/v1/student/templates')
export class StudentTemplateController {
  constructor(private readonly templates: TemplateService) {}
  @Get() list(@Req() request: AuthRequest) { return this.templates.list(request.identity!); }
}

@Controller('api/v1/admin/templates')
export class AdminTemplateController {
  constructor(private readonly templates: TemplateService) {}
  @Get() list(@Req() request: AuthRequest) { return this.templates.list(request.identity!); }
  @Post() publish(@Req() request: AuthRequest, @Body() body: unknown, @Headers('idempotency-key') key: unknown) {
    return this.templates.publish(request.identity!, body, key);
  }
}
