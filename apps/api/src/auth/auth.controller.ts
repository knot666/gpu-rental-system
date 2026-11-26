import { Body, Controller, Get, Param, Post, Put, Req, Res } from '@nestjs/common';
import type { Response } from 'express';
import { AuthService, clearLoginCookie, clearSessionCookie, loginCookie, sessionCookie } from './auth.service';
import { AuthRequest, Public } from './auth.guard';

@Controller('api/v1')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Get('auth/csrf') @Public()
  csrf(@Res({ passthrough: true }) response: Response) {
    const token = this.auth.newLoginToken();
    response.setHeader('Set-Cookie', loginCookie(token));
    return { csrfToken: this.auth.csrfForToken(token) };
  }

  @Post('auth/login') @Public()
  async login(@Body() body: unknown, @Req() request: AuthRequest, @Res({ passthrough: true }) response: Response) {
    const input = body && typeof body === 'object' ? body as Record<string, unknown> : {};
    const clientIp = request.ip || request.socket.remoteAddress;
    if (!clientIp) throw new Error('无法确定客户端地址');
    const result = await this.auth.login(input.email, input.password, clientIp, request.requestId);
    response.setHeader('Set-Cookie', [sessionCookie(result.token), clearLoginCookie()]);
    return { user: result.user, csrfToken: result.csrfToken };
  }

  @Get('auth/me')
  me(@Req() request: AuthRequest) { return { user: request.identity, csrfToken: this.auth.csrfForToken(request.sessionToken!) }; }

  @Post('auth/logout')
  async logout(@Req() request: AuthRequest, @Res({ passthrough: true }) response: Response) {
    await this.auth.logout(request.identity!, request.sessionToken!, request.requestId);
    response.setHeader('Set-Cookie', clearSessionCookie());
    return { ok: true };
  }

  // 供后续模块调用的授权边界验证接口；不读取或创建业务对象。
  @Get('access/ownership/:ownerId')
  ownedRead(@Param('ownerId') ownerId: string, @Req() request: AuthRequest) {
    this.auth.assertOwner(request.identity!, ownerId);
    return { authorized: true };
  }

  @Put('access/ownership/:ownerId')
  ownedWrite(@Param('ownerId') ownerId: string, @Req() request: AuthRequest) {
    this.auth.assertOwner(request.identity!, ownerId);
    return { authorized: true };
  }

  @Get('access/admin')
  admin(@Req() request: AuthRequest) {
    this.auth.assertAdmin(request.identity!);
    return { authorized: true };
  }

  @Get('access/emergency')
  emergency(@Req() request: AuthRequest) {
    this.auth.assertEmergency(request.identity!);
    return { authorized: true };
  }
}
