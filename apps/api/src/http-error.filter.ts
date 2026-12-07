import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthError } from './auth/auth.service';
import { persistEvent, safeErrorCode } from './operations/audit';

@Catch()
export class HttpErrorFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const request = host.switchToHttp().getRequest<Request & { requestId?: string }>();
    const response = host.switchToHttp().getResponse<Response>();
    const status = error instanceof AuthError ? error.status : error instanceof HttpException ? error.getStatus() : 500;
    const code = error instanceof AuthError ? error.code : status === 404 ? 'NOT_FOUND' : status === 400 ? 'INVALID_INPUT' : 'INTERNAL_ERROR';
    const message = error instanceof AuthError ? error.message : status === 404 ? '路径不存在' : status === 400 ? '请求格式无效' : '服务器暂时不可用';
    if (status >= 500) {
      persistEvent({ component: 'api', operation: 'request-failure', outcome: 'error',
        requestId: request.requestId, errorCode: safeErrorCode(error) });
      console.error('请求处理失败', request.requestId, safeErrorCode(error));
    }
    response.status(status).json({ code, message, details: null, requestId: request.requestId || '' });
  }
}
