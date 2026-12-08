import { Controller, Get, Query, Req } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { AuthRequest } from '../auth/auth.guard';
import { AuthError, AuthService } from '../auth/auth.service';
import { loadConfig } from '../config';
import { DbService } from '../db/db.service';
import { reportTime, reportInstant } from '../db/report-time';
import { safeErrorCode } from './audit';

const filterNames = ['from', 'to', 'serverId', 'gpuModel', 'mode', 'endKind', 'endReason', 'section', 'cursor'];
const choices = {
  mode: ['hour', 'day', 'none'],
  endKind: ['normal', 'emergency', 'active'],
  endReason: ['shutdown', 'terminate', 'balance_insufficient', 'expired', 'idle_reclaimed', 'emergency'],
  section: ['rentals', 'ledger', 'users'],
};
const invalid = () => new AuthError(400, 'INVALID_INPUT', '运营统计的时间、筛选或分页参数无效');
const pageSize = 50;
// 下标时间保留 PostgreSQL 微秒，签名同时固定用户、筛选与来源快照。
type Cursor = { scope: string; asOf: string; snapshot: string; lineage: string; at: string | null; id: string | null };
type Report = {
  _snapshot: string;
  _lineage: string;
  range: { asOf: string };
  detail: { items: Array<{ id: string; cursorAt: string }>; nextCursor?: string | null; firstCursor?: string };
};

@Controller('api/v1/admin/analytics')
export class AnalyticsController {
  private readonly secret = loadConfig().sessionSecret;

  constructor(private readonly db: DbService, private readonly auth: AuthService) {}

  private encode(value: Cursor) {
    const payload = Buffer.from(JSON.stringify(value)).toString('base64url');
    return payload + '.' + this.signature(payload).toString('base64url');
  }

  private signature(payload: string) {
    return createHmac('sha256', this.secret).update('operations-analytics:' + payload).digest();
  }

  private decode(raw: string, scope: string): Cursor {
    try {
      if (!/^[\w-]{1,6000}\.[\w-]{43}$/.test(raw)) throw invalid();
      const [payload, signature] = raw.split('.');
      const given = Buffer.from(signature, 'base64url');
      const expected = this.signature(payload);
      if (given.length !== expected.length || !timingSafeEqual(expected, given)) throw invalid();
      const value = JSON.parse(Buffer.from(payload, 'base64url').toString()) as Cursor;
      const isFirstPage = value.at === null && value.id === null;
      if (value.scope !== scope || !reportTime(value.asOf) ||
        typeof value.snapshot !== 'string' || !/^\d+:\d+:(?:\d+(?:,\d+)*)?$/.test(value.snapshot) ||
        typeof value.lineage !== 'string' || !/^\d+(?:\.\d+)?:\d+$/.test(value.lineage) ||
        !isFirstPage && (!reportTime(value.at) || typeof value.id !== 'string' ||
          !/^[\da-f-]{36}(?::\d{1,3})?$/i.test(value.id))) throw invalid();
      return value;
    } catch { throw invalid(); }
  }

  @Get()
  async get(@Req() request: AuthRequest, @Query() query: Record<string, unknown>) {
    const actor = request.identity!;
    this.auth.assertAdmin(actor);
    if (Object.entries(query).some(([key, value]) => !filterNames.includes(key) || typeof value !== 'string')) throw invalid();
    const { from, to, serverId, gpuModel, mode, endKind, endReason, section = 'rentals', cursor } = query as Record<string, string | undefined>;
    if (from !== undefined && !reportTime(from) || to !== undefined && !reportTime(to) ||
      from !== undefined && to !== undefined && reportInstant(from) >= reportInstant(to)) throw invalid();
    if (serverId !== undefined && !/^[a-z][a-z0-9-]{1,31}$/.test(serverId) ||
      gpuModel !== undefined && (gpuModel !== gpuModel.trim() || !gpuModel || gpuModel.length > 100 || gpuModel.includes('\u0000'))) throw invalid();
    if (Object.entries(choices).some(([key, options]) => query[key] !== undefined && !options.includes(query[key] as string))) throw invalid();
    const filters = [mode ?? null, endKind ?? null, endReason ?? null, section];
    const scope = createHmac('sha256', this.secret).update(JSON.stringify([
      actor.id, from, to, serverId, gpuModel, ...filters,
    ])).digest('base64url');
    const before = cursor === undefined ? null : this.decode(cursor, scope);
    try {
      const result = await this.db.query<{ report: Report }>(
        'SELECT operations_analytics($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) AS report',
        [actor.id, from ?? null, to ?? null, before?.asOf ?? null, serverId ?? null, gpuModel ?? null, ...filters,
          before?.at ?? null, before?.id ?? null, before?.snapshot ?? null, before?.lineage ?? null],
      );
      const { _snapshot: snapshot, _lineage: lineage, ...report } = result.rows[0].report;
      const bookmark = { scope, asOf: report.range.asOf, snapshot, lineage };
      report.detail.firstCursor = this.encode({ ...bookmark, at: null, id: null });
      const items = report.detail.items;
      const last = items[pageSize - 1];
      report.detail.items = items.slice(0, pageSize);
      report.detail.nextCursor = items.length > pageSize
        ? this.encode({ ...bookmark, at: last.cursorAt, id: last.id }) : null;
      return report;
    } catch (error) {
      if (safeErrorCode(error) === '42501') throw new AuthError(403, 'FORBIDDEN', '管理员权限已变更或账号不可用');
      if (safeErrorCode(error) === '22023') throw invalid();
      throw error;
    }
  }
}
