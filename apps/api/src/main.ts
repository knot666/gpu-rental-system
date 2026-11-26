import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { HttpErrorFilter } from './http-error.filter';
import { loadConfig } from './config';

export async function start(portOverride?: number) {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: true });
  const trustedProxies = loadConfig().trustedProxyCidrs;
  app.set('trust proxy', trustedProxies.length ? trustedProxies : false);
  app.use((request: { requestId?: string }, response: { setHeader: (name: string, value: string) => void }, next: () => void) => {
    request.requestId = randomUUID();
    response.setHeader('X-Request-Id', request.requestId);
    response.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.useGlobalFilters(new HttpErrorFilter());
  await app.listen(portOverride ?? loadConfig().port, '127.0.0.1');
  return app;
}
if (require.main === module) start().catch(error => { console.error(error); process.exitCode = 1; });
