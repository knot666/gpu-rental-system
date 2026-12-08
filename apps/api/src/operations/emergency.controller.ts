import { Body, Controller, Get, Headers, Param, Post, Query, Req } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { AuthRequest } from '../auth/auth.guard';
import { AuthError, AuthService } from '../auth/auth.service';
import { DbService } from '../db/db.service';
import { persistEvent, safeErrorCode } from './audit';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const hash = (value: string) => createHash('sha256').update(value).digest();
const validKey = (value: unknown): value is string => typeof value === 'string' && /^[\x21-\x7e]{8,128}$/.test(value);

@Controller('api/v1/admin/operations/rentals')
export class EmergencyController {
  constructor(private readonly db: DbService, private readonly auth: AuthService) {}

  private async read<T>(sql: string, args: unknown[], forbiddenMessage: string): Promise<T> {
    try {
      return (await this.db.query<{ value: T }>(sql, args)).rows[0].value;
    } catch (error) {
      if (safeErrorCode(error) === '42501') throw new AuthError(403, 'FORBIDDEN', forbiddenMessage);
      if (safeErrorCode(error) === 'P0003') throw new AuthError(409, 'STATE_CHANGED', '订单已结束或已到期，请刷新');
      if (safeErrorCode(error) === '55000') throw new AuthError(409, 'RECONCILIATION_REQUIRED', '账务或权益待核，当前权益已保留');
      throw error;
    }
  }

  @Get()
  async list(@Req() request: AuthRequest, @Query('cursor') cursor?: string) {
    this.auth.assertAdmin(request.identity!);
    if (cursor && !uuid.test(cursor)) throw new AuthError(400, 'INVALID_INPUT', '分页游标无效');
    const items = await this.read<{ id: string }[]>('SELECT rental_admin_metadata($1,NULL,$2) AS value',
      [request.identity!.id, cursor ?? null], '管理员权限已变更或账号不可用');
    return { items: items.slice(0, 100), nextCursor: items.length > 100 ? items[99].id : null };
  }

  @Get('emergency-result')
  async result(@Req() request: AuthRequest, @Query('key') key: string) {
    this.auth.assertEmergency(request.identity!);
    if (!validKey(key)) throw new AuthError(400, 'INVALID_INPUT', '幂等键无效');
    const receipt = await this.read('SELECT rental_emergency_result($1,$2) AS value',
      [request.identity!.id, hash(key)], '紧急授权已撤销或账号不可用');
    if (!receipt) throw new AuthError(404, 'NOT_FOUND', '尚未找到该次紧急结束结果');
    return receipt;
  }

  @Get(':id')
  async detail(@Req() request: AuthRequest, @Param('id') id: string) {
    this.auth.assertAdmin(request.identity!);
    if (!uuid.test(id)) throw new AuthError(404, 'NOT_FOUND', '订单不存在');
    const [item] = await this.read<unknown[]>('SELECT rental_admin_metadata($1,$2,NULL) AS value',
      [request.identity!.id, id], '管理员权限已变更或账号不可用');
    if (!item) throw new AuthError(404, 'NOT_FOUND', '订单不存在');
    return item;
  }

  @Get(':id/emergency-quote')
  async quote(@Req() request: AuthRequest, @Param('id') id: string) {
    this.auth.assertEmergency(request.identity!);
    if (!uuid.test(id)) throw new AuthError(404, 'NOT_FOUND', '订单不存在');
    const value = await this.read('SELECT rental_emergency_quote($1,$2) AS value',
      [request.identity!.id, id], '紧急授权已撤销或账号不可用');
    if (!value) throw new AuthError(404, 'NOT_FOUND', '订单不存在');
    return value;
  }

  @Post(':id/emergency-end')
  async end(@Req() request: AuthRequest, @Param('id') id: string, @Body() input: unknown,
    @Headers('idempotency-key') key: unknown) {
    try {
      this.auth.assertEmergency(request.identity!);
      const body = input as { category?: unknown; reason?: unknown; evidence?: unknown; confirm?: unknown } | null;
      if (!uuid.test(id) || !validKey(key) || !body || body.confirm !== true ||
          typeof body.category !== 'string' || !['security_incident', 'severe_state_error', 'platform_failure'].includes(body.category) ||
          typeof body.reason !== 'string' || !body.reason.trim() || body.reason.length > 500 ||
          typeof body.evidence !== 'string' || !body.evidence.trim() || body.evidence.length > 2000) {
        throw new AuthError(400, 'INVALID_INPUT', '请选择限定事由，并填写原因、证据及确认结果');
      }
      const normalized = [id, body.category, body.reason.trim(), body.evidence.trim()];
      const result = await this.db.query('SELECT rental_emergency_end($1,$2,$3,$4,$5,$6,$7,$8) AS result',
        [request.identity!.id, ...normalized, hash(key), hash(JSON.stringify(normalized)), request.requestId]);
      return result.rows[0].result;
    } catch (error) {
      persistEvent({ component: 'api', operation: 'emergency-end', outcome: 'error',
        requestId: request.requestId, errorCode: safeErrorCode(error) });
      if (error instanceof AuthError) throw error;
      const code = safeErrorCode(error);
      if (code === '42501') throw new AuthError(403, 'EMERGENCY_FORBIDDEN', '紧急授权已撤销或账号不可用');
      if (code === '23505') throw new AuthError(409, 'IDEMPOTENCY_CONFLICT', '幂等键已用于不同请求');
      if (code === 'P0002') throw new AuthError(404, 'NOT_FOUND', '订单不存在');
      if (code === 'P0003') throw new AuthError(409, 'STATE_CHANGED', '订单已结束、已到期或正在结算，请刷新');
      if (code === '55000') throw new AuthError(409, 'RECONCILIATION_REQUIRED', '账务或权益待核，当前权益已保留');
      if (code === '22023') throw new AuthError(400, 'INVALID_INPUT', '紧急结束参数无效');
      if (code === '40001' || code === '40P01') throw new AuthError(409, 'RETRY_REQUIRED', '状态正在变化，请使用同一请求重试');
      throw error;
    }
  }
}
