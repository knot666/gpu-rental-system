import { Body, Controller, Get, Headers, Post, Req } from '@nestjs/common';
import { AuthRequest } from '../auth/auth.guard';
import { AuthError, AuthService } from '../auth/auth.service';
import { DbService } from '../db/db.service';
import { WalletService } from '../wallet/wallet.service';
import { importAudit } from './audit';

@Controller('api/v1/admin/reconciliation')
export class ReconciliationController {
  constructor(private readonly db: DbService, private readonly auth: AuthService, private readonly wallet: WalletService) {}

  @Get()
  async read(@Req() request: AuthRequest) {
    this.auth.assertAdmin(request.identity!);
    const result = await this.db.query(`SELECT
      (SELECT coalesce(jsonb_agg(r ORDER BY r.occurred_at DESC),'[]') FROM
        (SELECT * FROM reconciliation_runs ORDER BY occurred_at DESC,id DESC LIMIT 30) r) AS runs,
      (SELECT coalesce(jsonb_agg(h),'[]') FROM reconciliation_holds h) AS holds,
      (SELECT coalesce(jsonb_agg(a ORDER BY a.occurred_at DESC),'[]') FROM
        (SELECT * FROM reconciliation_actions ORDER BY occurred_at DESC,id DESC LIMIT 50) a) AS actions`);
    return result.rows[0];
  }

  @Post('runs')
  run(@Req() request: AuthRequest, @Body() body: unknown, @Headers('idempotency-key') key: unknown) {
    return this.command(request, body, key, false);
  }

  @Post('repairs')
  repair(@Req() request: AuthRequest, @Body() body: unknown, @Headers('idempotency-key') key: unknown) {
    return this.command(request, body, key, true);
  }

  @Post('corrections')
  correct(@Req() request: AuthRequest, @Body() body: unknown, @Headers('idempotency-key') key: unknown) {
    return this.wallet.correct(request.identity!, body, key, request.requestId);
  }

  private async command(request: AuthRequest, body: unknown, key: unknown, repair: boolean) {
    this.auth.assertAdmin(request.identity!);
    const reason = (body as { reason?: unknown } | null)?.reason;
    if (typeof reason !== 'string' || !reason.trim() || reason.length > 500 ||
      typeof key !== 'string' || !/^[\x21-\x7e]{8,128}$/.test(key)) throw new AuthError(400, 'INVALID_INPUT', '请输入原因和有效幂等键');
    try {
      const result = await this.db.query('SELECT ' + (repair ? 'reconciliation_repair' : 'reconciliation_run') + '($1,$2,$3) AS result',
        [request.identity!.id, key, reason.trim()]);
      return result.rows[0].result;
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === '23505') throw new AuthError(409, 'IDEMPOTENCY_CONFLICT', '幂等键已用于不同请求');
      if (code === '55000') throw new AuthError(409, 'RECONCILIATION_REQUIRED', '权威证据尚有差异，请核查历史及备份恢复记录');
      throw error;
    }
  }

  @Get('health')
  async health(@Req() request: AuthRequest) {
    this.auth.assertAdmin(request.identity!);
    await importAudit(this.db.pool);
    const heartbeat = await this.db.query(`SELECT required.component,h.seen_at,h.last_success_at,h.lag_seconds,
      h.seen_at IS NULL OR h.seen_at<clock_timestamp()-interval '90 seconds' AS stale,
      coalesce(h.lag_seconds>120,false) AS delayed,
      h.seen_at IS NOT NULL AND (h.last_success_at IS NULL OR h.last_success_at<h.seen_at) AS failed
      FROM unnest(ARRAY['rental','image','retention','monitor','notice','reconciliation']) required(component)
      LEFT JOIN operational_heartbeats h USING(component) ORDER BY required.component`);
    const api = await this.db.query(`SELECT operation,count(*)::integer AS requests,
      percentile_cont(.95) WITHIN GROUP(ORDER BY duration_ms) AS p95_ms,
      count(*) FILTER(WHERE outcome='error')::integer AS failures
      FROM operational_events WHERE component='api' AND occurred_at>clock_timestamp()-interval '15 minutes'
      GROUP BY operation`);
    const recent = await this.db.query(`SELECT * FROM operational_events WHERE outcome='error'
      OR operation IN ('backup','restore') ORDER BY occurred_at DESC,id DESC LIMIT 50`);
    return { workers: heartbeat.rows, api: api.rows.map(row => ({ ...row,
      slow: Number(row.p95_ms) > (row.operation === 'purchase' ? 5000 : 2000) })),
    events: recent.rows, thresholds: { heartbeatSeconds: 90, lagSeconds: 120, readMs: 2000, purchaseMs: 5000 },
    availabilityTarget: '月度 99.9%，需持续运行测量' };
  }
}
