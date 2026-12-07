import { randomUUID } from 'node:crypto';
import { mkdirSync, openSync, writeFileSync, fsyncSync, closeSync, renameSync, readdirSync, readFileSync, unlinkSync } from 'node:fs';
import { resolve, join } from 'node:path';
import type { Pool } from 'pg';

export interface OperationalEvent {
  id: string;
  occurredAt: string;
  component: string;
  operation: string;
  requestId?: string;
  outcome: 'ok' | 'error';
  durationMs?: number;
  errorCode?: string;
  detail?: Record<string, unknown>;
}

export function auditDirectory() {
  return resolve(process.env.OPERATIONAL_AUDIT_DIR ?? '.gridline-audit');
}

export function persistEvent(input: Omit<OperationalEvent, 'id' | 'occurredAt'>): OperationalEvent {
  const event = { ...input, id: randomUUID(), occurredAt: new Date().toISOString() };
  const directory = auditDirectory();
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, event.id + '.pending');
  const descriptor = openSync(temporary, 'wx', 0o600);
  try {
    writeFileSync(descriptor, JSON.stringify(event));
    fsyncSync(descriptor);
  } finally { closeSync(descriptor); }
  renameSync(temporary, join(directory, event.id + '.json'));
  return event;
}

export function safeErrorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{2,40}$/.test(code) ? code : 'OPERATION_FAILED';
}

export async function importAudit(pool: Pool, limit = 500) {
  const directory = auditDirectory();
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  let imported = 0;
  for (const name of readdirSync(directory).filter(name => /^[0-9a-f-]{36}\.json$/.test(name)).sort().slice(0, limit)) {
    const file = join(directory, name);
    let value: string;
    try { value = readFileSync(file, 'utf8'); }
    catch (error) { if (safeErrorCode(error) === 'ENOENT') continue; throw error; }
    const event = JSON.parse(value) as OperationalEvent;
    await pool.query('SELECT operational_record($1)', [event]);
    try { unlinkSync(file); }
    catch (error) { if (safeErrorCode(error) !== 'ENOENT') throw error; }
    imported++;
  }
  return imported;
}

export async function observeWorker<T extends { status: string }[]>(
  pool: Pool, component: string, work: () => Promise<T>,
) {
  const started = performance.now();
  try {
    const result = await work();
    const success = !result.some(item => item.status === 'error');
    persistEvent({ component, operation: 'worker-pass', outcome: success ? 'ok' : 'error',
      durationMs: Math.round(performance.now() - started), detail: { processed: result.length } });
    await importAudit(pool);
    await pool.query('SELECT operational_heartbeat($1,$2,$3)', [component, success, { processed: result.length }]);
    return result;
  } catch (error) {
    persistEvent({ component, operation: 'worker-pass', outcome: 'error', errorCode: safeErrorCode(error),
      durationMs: Math.round(performance.now() - started) });
    throw error;
  }
}
