import { isIP } from 'node:net';

export interface AppConfig { databaseUrl: string; appOrigin: string; sessionSecret: string; port: number; trustedProxyCidrs: string[] }

function parseTrustedProxies(raw: string | undefined): string[] {
  if (!raw?.trim()) return [];
  return raw.split(',').map(part => part.trim()).map(value => {
    const [address, prefix, extra] = value.split('/');
    const family = isIP(address);
    const max = family === 4 ? 32 : 128;
    if (!family || extra || (prefix !== undefined && (!/^\d+$/.test(prefix) || Number(prefix) < 1 || Number(prefix) > max))) {
      throw new Error('TRUSTED_PROXY_CIDRS 只能包含明确的 IP 或非全网 CIDR');
    }
    return value;
  });
}

export function loadConfig(): AppConfig {
  const databaseUrl = process.env.DATABASE_URL;
  const appOrigin = process.env.APP_ORIGIN;
  const sessionSecret = process.env.SESSION_SECRET;
  const port = Number(process.env.PORT || '3000');
  if (!databaseUrl || !appOrigin || !sessionSecret || sessionSecret.length < 32) {
    throw new Error('须配置 DATABASE_URL、APP_ORIGIN 和至少 32 字符的 SESSION_SECRET');
  }
  const origin = new URL(appOrigin);
  if (origin.origin !== appOrigin || !['http:', 'https:'].includes(origin.protocol)) throw new Error('APP_ORIGIN 必须是完整来源');
  if (origin.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(origin.hostname)) throw new Error('非本机 APP_ORIGIN 必须使用 HTTPS');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 无效');
  return { databaseUrl, appOrigin, sessionSecret, port, trustedProxyCidrs: parseTrustedProxies(process.env.TRUSTED_PROXY_CIDRS) };
}
