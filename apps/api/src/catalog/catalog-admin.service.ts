import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Identity } from '@gridline/contracts';
import { AuthError, AuthService } from '../auth/auth.service';
import { DbService } from '../db/db.service';

type Price = { gpuHourly: string; gpuDaily: string; cpuHourly: string; memoryGiBHourly: string; storageGiBHourly: string; effectiveAt: string };
type Command = { reason: string; gpuModel: string; onSale: boolean; gpuTotal: number; cpuTotal: number;
  memoryGiBTotal: number; storageGiBTotal: number; dailyRentalMaxDays: number; expectedRevision: string; price?: Price };
type ServerRow = { id: string; name: string; gpu_model: string; on_sale: boolean; gpu_total: number; gpu_occupied: number;
  cpu_total: number; cpu_occupied: number; memory_gib_total: number; memory_gib_occupied: number;
  storage_gib_total: number; storage_gib_occupied: number; daily_rental_max_days: number; config_revision: string; updated_at: Date };
type VersionRow = { id: string; effective_at: Date; gpu_hourly: string; gpu_daily: string; cpu_hourly: string; memory_gib_hourly: string; storage_gib_hourly: string };
const digest = (value: string) => createHash('sha256').update(value).digest();
const pricePattern = /^(?:0|[1-9]\d{0,7})(?:\.\d{1,4})?$/;
const serverPattern = /^[a-z][a-z0-9-]{1,31}$/;
const integer = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 2147483647;
const snapshot = (c: ServerRow) => ({ id: c.id, name: c.name, gpuModel: c.gpu_model, onSale: c.on_sale, configRevision: String(c.config_revision),
  gpu: { total: c.gpu_total, occupied: c.gpu_occupied, available: c.gpu_total - c.gpu_occupied },
  cpu: { total: c.cpu_total, occupied: c.cpu_occupied, available: c.cpu_total - c.cpu_occupied },
  memoryGiB: { total: c.memory_gib_total, occupied: c.memory_gib_occupied, available: c.memory_gib_total - c.memory_gib_occupied },
  storageGiB: { total: c.storage_gib_total, occupied: c.storage_gib_occupied, available: c.storage_gib_total - c.storage_gib_occupied },
  dailyRentalMaxDays: c.daily_rental_max_days, updatedAt: c.updated_at });
const version = (p: VersionRow) => ({ versionId: p.id, effectiveAt: p.effective_at, gpuHourly: p.gpu_hourly,
  gpuDaily: p.gpu_daily, cpuHourly: p.cpu_hourly, memoryGiBHourly: p.memory_gib_hourly, storageGiBHourly: p.storage_gib_hourly });
const invalid = (message = '配置、原因或幂等键无效') => new AuthError(400, 'INVALID_INPUT', message);

@Injectable()
export class CatalogAdminService {
  constructor(private readonly db: DbService, private readonly auth: AuthService) {}

  async list(user: Identity) {
    this.auth.assertAdmin(user);
    const result = await this.db.query<ServerRow & VersionRow & { price_version_id: string; price_effective_at: Date; next_price_id: string | null; next_effective_at: Date | null }>(`
      WITH snap AS (SELECT statement_timestamp() AS at)
      SELECT c.*,p.id::text AS price_version_id,p.effective_at AS price_effective_at,
        p.gpu_hourly::text,p.gpu_daily::text,p.cpu_hourly::text,p.memory_gib_hourly::text,p.storage_gib_hourly::text,
        future.id::text AS next_price_id,future.effective_at AS next_effective_at
      FROM server_capacity c CROSS JOIN snap
      JOIN LATERAL (SELECT * FROM catalog_price_versions v WHERE v.server_id=c.id AND v.effective_at<=snap.at ORDER BY v.effective_at DESC,v.id DESC LIMIT 1) p ON true
      LEFT JOIN LATERAL (SELECT id,effective_at FROM catalog_price_versions v WHERE v.server_id=c.id AND v.effective_at>snap.at ORDER BY v.effective_at,id LIMIT 1) future ON true
      ORDER BY c.display_order`);
    return { servers: result.rows.map(row => ({ ...snapshot(row), price: version({ ...row, id: row.price_version_id, effective_at: row.price_effective_at }),
      nextPrice: row.next_price_id ? { versionId: row.next_price_id, effectiveAt: row.next_effective_at } : null })) };
  }

  async update(user: Identity, serverId: string, body: unknown, key: unknown, requestId: string) {
    this.auth.assertAdmin(user);
    if (!serverPattern.test(serverId)) throw invalid();
    if (typeof key !== 'string' || !/^[\x21-\x7e]{8,128}$/.test(key)) throw invalid();
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid();
    const b = body as Record<string, unknown>;
    const allowed = ['reason','gpuModel','onSale','gpuTotal','cpuTotal','memoryGiBTotal','storageGiBTotal','dailyRentalMaxDays','expectedRevision','price'];
    if (Object.keys(b).some(k => !allowed.includes(k)) ||
      typeof b.reason !== 'string' || !b.reason.trim() || b.reason.trim().length > 500 ||
      typeof b.gpuModel !== 'string' || !b.gpuModel.trim() || b.gpuModel.trim().length > 100 ||
      typeof b.onSale !== 'boolean' || !integer(b.gpuTotal) || !integer(b.cpuTotal) ||
      !integer(b.memoryGiBTotal) || !integer(b.storageGiBTotal) || !integer(b.dailyRentalMaxDays) ||
      typeof b.expectedRevision !== 'string' || !/^(?:0|[1-9][0-9]{0,18})$/.test(b.expectedRevision) ||
      (b.dailyRentalMaxDays as number) < 1 || (b.dailyRentalMaxDays as number) > 365) throw invalid();
    let price: Price | undefined;
    if (b.price !== undefined) {
      if (!b.price || typeof b.price !== 'object' || Array.isArray(b.price)) throw invalid();
      const p = b.price as Record<string, unknown>;
      if (Object.keys(p).sort().join(',') !== ['gpuHourly','gpuDaily','cpuHourly','memoryGiBHourly','storageGiBHourly','effectiveAt'].sort().join(',') ||
        !['gpuHourly','gpuDaily','cpuHourly','memoryGiBHourly','storageGiBHourly'].every(k => typeof p[k] === 'string' && pricePattern.test(p[k])) ||
        typeof p.effectiveAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(p.effectiveAt) ||
        !Number.isFinite(Date.parse(p.effectiveAt))) throw invalid('价格或生效时间无效');
      price = p as Price;
    }
    const input: Command = { reason: b.reason.trim(), gpuModel: b.gpuModel.trim(), onSale: b.onSale,
      gpuTotal: b.gpuTotal as number, cpuTotal: b.cpuTotal as number, memoryGiBTotal: b.memoryGiBTotal as number,
      storageGiBTotal: b.storageGiBTotal as number, dailyRentalMaxDays: b.dailyRentalMaxDays as number,
      expectedRevision: b.expectedRevision, price };
    const keyHash = digest(key), requestHash = digest(JSON.stringify({ actor: user.id, serverId, input }));
    try {
      const returned = await this.db.query<{ result: unknown }>(
        'SELECT catalog_admin_command($1,$2,$3,$4,$5,$6) AS result',
        [user.id,serverId,JSON.stringify(input),keyHash,requestHash,requestId]);
      return returned.rows[0].result;
    } catch (cause) {
      const failure = cause as { code?: string; message?: string };
      if (failure.code === '23505') throw new AuthError(409, 'IDEMPOTENCY_CONFLICT', '幂等键已用于不同请求或价格生效时刻重复');
      if (failure.code === 'P0002') throw new AuthError(404, 'NOT_FOUND', '服务器不存在');
      if (failure.code === 'P0003') throw new AuthError(409, 'CONFIG_CONFLICT', '资源配置已变化，请刷新后重新确认');
      if (failure.code === '42501') throw new AuthError(403, 'FORBIDDEN', '无管理员权限');
      if (failure.code === '22023' || failure.code === '23514')
        throw new AuthError(422, failure.message?.includes('容量') ? 'CAPACITY_BELOW_OCCUPIED' : 'INVALID_POLICY', failure.message || '资源配置无效');
      throw cause;
    }
  }

  async retryNotice(user: Identity, id: string, body: unknown, key: unknown, requestId: string) {
    this.auth.assertAdmin(user);
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id) ||
      typeof key !== 'string' || !/^[\x21-\x7e]{8,128}$/.test(key) ||
      !body || typeof body !== 'object' || Array.isArray(body)) throw invalid();
    const input = body as Record<string,unknown>;
    if (Object.keys(input).length !== 1 || typeof input.reason !== 'string' ||
      !input.reason.trim() || input.reason.trim().length > 500) throw invalid();
    const reason = input.reason.trim();
    try {
      const result = await this.db.query<{ result: unknown }>('SELECT catalog_retry_notice_command($1,$2,$3,$4,$5,$6) AS result',
        [user.id,id,reason,digest(key),digest(JSON.stringify({ actor: user.id,id,reason })),requestId]);
      return result.rows[0].result;
    } catch (cause) {
      const failure = cause as { code?: string };
      if (failure.code === '23505') throw new AuthError(409, 'IDEMPOTENCY_CONFLICT', '幂等键已用于不同请求');
      if (failure.code === 'P0003') throw new AuthError(409, 'NOTICE_CONFLICT', '只有失败投递可以重排');
      if (failure.code === 'P0002') throw new AuthError(404, 'NOT_FOUND', '通知外发箱记录不存在');
      if (failure.code === '42501') throw new AuthError(403, 'FORBIDDEN', '无管理员权限');
      throw cause;
    }
  }
  async ownNotices(user: Identity, ownerId: string) {
    if (user.role !== 'student' || user.id !== ownerId) throw new AuthError(403, 'FORBIDDEN', '无权查看其他用户的通知');
    const rows = await this.db.query<{ id: string; server_id: string; title: string; content: string; effective_at: Date; created_at: Date }>(
      'SELECT * FROM catalog_read_own_price_notices($1)', [ownerId]);
    return { notices: rows.rows.map(row => ({ id: row.id, serverId: row.server_id, title: row.title,
      content: row.content, effectiveAt: row.effective_at, createdAt: row.created_at })) };
  }
}
