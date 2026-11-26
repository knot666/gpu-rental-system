import { CanActivate, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { Identity } from '@gridline/contracts';
import { AuthError, AuthService } from './auth.service';
import { loadConfig } from '../config';

export const Public = () => SetMetadata('public', true);
export interface AuthRequest extends Request { identity?: Identity; sessionToken?: string; requestId: string }

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly auth: AuthService) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>('public', [context.getHandler(), context.getClass()])) return true;
    const req = context.switchToHttp().getRequest<AuthRequest>();
    const current = await this.auth.identity(req.headers.cookie);
    req.identity = current.user;
    req.sessionToken = current.token;
    return true;
  }
}

@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<AuthRequest>();
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;
    const origin = req.headers.origin;
    const fetchSite = req.headers['sec-fetch-site'];
    if (origin !== loadConfig().appOrigin || (fetchSite && !['same-origin', 'none'].includes(String(fetchSite)))) {
      throw new AuthError(403, 'CSRF_REJECTED', '请求来源验证失败');
    }
    const login = req.path === '/api/v1/auth/login';
    const csrf = req.headers['x-csrf-token'];
    if (typeof csrf !== 'string' || !this.auth.validateCsrf(req.headers.cookie, csrf, login)) {
      throw new AuthError(403, 'CSRF_REJECTED', 'CSRF 令牌无效');
    }
    return true;
  }
}
