import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { HttpErrorFilter } from './http-error.filter';
import { loadConfig } from './config';
import { persistEventAsync } from './operations/audit';
import type { Request, Response } from 'express';

export async function start(portOverride?: number) {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: true });
  app.enableShutdownHooks(['SIGTERM', 'SIGINT']);
  const trustedProxies = loadConfig().trustedProxyCidrs;
  app.set('trust proxy', trustedProxies.length ? trustedProxies : false);
  app.use((request: Request & { requestId?: string }, response: Response, next: () => void) => {
    request.requestId = randomUUID();
    const started = performance.now();
    response.setHeader('X-Request-Id', request.requestId);
    response.setHeader('Cache-Control', 'no-store');
    response.once('finish', () => {
      try {
        void persistEventAsync({ component: 'api', operation: request.method === 'POST' && request.path === '/api/v1/student/rentals' ? 'purchase' : 'request',
          requestId: request.requestId, outcome: response.statusCode >= 500 ? 'error' : 'ok',
          durationMs: Math.round(performance.now() - started), detail: { status: response.statusCode } })
          .catch(() => console.error('独立审计写入失败', request.requestId));
      } catch { console.error('独立审计写入失败', request.requestId); }
    });
    next();
  });
  app.useGlobalFilters(new HttpErrorFilter());
  await app.listen(portOverride ?? loadConfig().port, '127.0.0.1');
  return app;
}
if (require.main === module) start().catch(error => { console.error(error); process.exitCode = 1; });
