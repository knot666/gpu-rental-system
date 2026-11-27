import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Identity } from '@gridline/contracts';
import { AuthError } from '../auth/auth.service';
import { DbService } from '../db/db.service';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const hash = (text: string) => createHash('sha256').update(text).digest();
type RequestRow = { id: string; user_id: string; extra_gpu: number; reason: string; status: string; created_at: Date;
  decided_at: Date | null; decision_reason: string | null; decided_by: string | null; starts_at: Date | null;
  expires_at: Date | null; replaced_at: Date | null; occupied_gpu: number; current_extra_gpu: number; applicant_email: string;
  snapshot_at: Date; created_at_cursor: string; display_status: string };
const requestView = (r: RequestRow) => ({ id: r.id, userId: r.user_id, extraGpu: r.extra_gpu, reason: r.reason,
  status: r.display_status,
  createdAt: r.created_at, decidedAt: r.decided_at, decisionReason: r.decision_reason,
  effectiveAt: r.starts_at, expiresAt: r.expires_at, replacedAt: r.replaced_at,
  occupiedGpu: r.occupied_gpu, currentExtraGpu: r.current_extra_gpu, applicantEmail: r.applicant_email, snapshotAt: r.snapshot_at });
const invalid = () => new AuthError(400, 'INVALID_INPUT', '请提供正整数增额、原因和有效幂等键');

@Injectable()
export class QuotaService {
  constructor(private readonly db: DbService) {}
  async current(user: Identity) {
    if (user.role !== 'student') throw new AuthError(403, 'FORBIDDEN', '仅学生可查看本人配额');
    const result = await this.db.query<{ at: Date; occupied: number; extra: number; expires: Date | null }>(`
      WITH snap AS (SELECT statement_timestamp() AS at)
      SELECT snap.at,coalesce(u.occupied_gpu,0)::int AS occupied,
        coalesce(g.extra_gpu,0)::int AS extra,g.expires_at AS expires
      FROM snap LEFT JOIN student_gpu_usage u ON u.user_id=$1
      LEFT JOIN LATERAL (SELECT extra_gpu,expires_at FROM quota_current_grant($1,snap.at)) g ON true`, [user.id]);
    const row = result.rows[0];
    return { userId: user.id, baseGpuLimit: 2, extraGpuLimit: row.extra, gpuLimit: 2+row.extra,
      occupiedGpu: row.occupied, availableGpu: Math.max(0,2+row.extra-row.occupied),
      overLimit: row.occupied>2+row.extra, expiresAt: row.expires, snapshotAt: row.at };
  }
  async ownRequests(user: Identity, cursor?: string) {
    if (user.role !== 'student') throw new AuthError(403, 'FORBIDDEN', '仅学生可查看本人申请');
    return this.rows(user,user.id,undefined,cursor);
  }
  async ownRequest(user: Identity, id: string) {
    if (user.role !== 'student' || !uuid.test(id)) throw new AuthError(404, 'NOT_FOUND', '申请不存在');
    const rows = (await this.rows(user,user.id,id)).requests;
    if (!rows.length) throw new AuthError(404, 'NOT_FOUND', '申请不存在');
    return rows[0];
  }
  async adminRequests(user: Identity, cursor?: string) {
    if (user.role !== 'admin') throw new AuthError(403, 'FORBIDDEN', '无管理员权限');
    return this.rows(user,undefined,undefined,cursor);
  }
  async adminRequest(user: Identity,id: string) {
    if (user.role !== 'admin') throw new AuthError(403,'FORBIDDEN','无管理员权限');
    if (!uuid.test(id)) throw new AuthError(404,'NOT_FOUND','申请不存在');
    const rows = (await this.rows(user,undefined,id)).requests;
    if (!rows.length) throw new AuthError(404,'NOT_FOUND','申请不存在');
    return rows[0];
  }
  private async rows(user: Identity, owner?: string, id?: string, cursor?: string) {
    let cursorAt: string | null=null,cursorId: string | null=null;
    if (cursor !== undefined) {
      if (!/^[A-Za-z0-9_-]{20,160}$/.test(cursor)) throw invalid();
      const decoded=Buffer.from(cursor,'base64url').toString('utf8');
      const match=/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z)\|([0-9a-f-]{36})$/.exec(decoded);
      if (!match || !uuid.test(match[2]) || !Number.isFinite(Date.parse(match[1]))) throw invalid();
      cursorAt=match[1];cursorId=match[2];
    }
    const result = await this.db.query<RequestRow>('SELECT * FROM quota_read_requests_page($1,$2,$3,$4,$5,$6)',
      [user.id,owner ?? null,id ?? null,cursorAt,cursorId,id ? 1 : 101]);
    const page=result.rows.slice(0,100),last=page.at(-1);
    return { requests: page.map(requestView), nextCursor: result.rows.length>100 && last ?
      Buffer.from(`${last.created_at_cursor}|${last.id}`).toString('base64url') : null };
  }
  async command(user: Identity, action: 'apply'|'withdraw'|'approve'|'reject', id: string | null, body: unknown, key: unknown, requestId: string) {
    if ((action === 'apply' || action === 'withdraw') && user.role !== 'student') throw new AuthError(403,'FORBIDDEN','仅学生可处理本人申请');
    if ((action === 'approve' || action === 'reject') && user.role !== 'admin') throw new AuthError(403,'FORBIDDEN','无管理员权限');
    if (typeof key !== 'string' || !/^[\x21-\x7e]{8,128}$/.test(key) || (id !== null && !uuid.test(id)) ||
      !body || typeof body !== 'object' || Array.isArray(body)) throw invalid();
    const data = body as Record<string, unknown>;
    let owner: string, extra: number | null = null, reason = '';
    if (action === 'apply') {
      if (Object.keys(data).sort().join(',') !== 'extraGpu,reason' ||
        typeof data.extraGpu !== 'number' || !Number.isSafeInteger(data.extraGpu) ||
        data.extraGpu < 1 || data.extraGpu > 2147483645 || typeof data.reason !== 'string') throw invalid();
      owner=user.id; extra=data.extraGpu; reason=data.reason.trim();
    } else if (action === 'withdraw') {
      if (Object.keys(data).length !== 0 || !id) throw invalid();
      // 隐藏他人对象，不把对象存在性透露给调用者。
      await this.ownRequest(user,id);
      owner=user.id;
    } else {
      if (Object.keys(data).sort().join(',') !== 'reason' || typeof data.reason !== 'string' || !id) throw invalid();
      reason=data.reason.trim(); owner=(await this.adminRequest(user,id)).userId;
    }
    if ((action !== 'withdraw') && (!reason || reason.length>500)) throw invalid();
    const keyHash=hash(`${user.id}:${action}:${key}`);
    const requestHash=hash(JSON.stringify({ actor:user.id,action,id,owner,extra,reason }));
    try {
      const result=await this.db.query<{ result: unknown }>('SELECT quota_command($1,$2,$3,$4,$5,$6,$7,$8,$9) AS result',
        [user.id,owner,id,action,extra,reason,keyHash,requestHash,requestId]);
      return result.rows[0].result;
    } catch (cause) {
      const failure=cause as {code?: string};
      if (failure.code==='23505') throw new AuthError(409,'IDEMPOTENCY_CONFLICT','原键请求不一致或已有待审申请');
      if (failure.code==='23514' || failure.code==='22023') throw new AuthError(400,'INVALID_INPUT','配额输入无效');
      if (failure.code==='P0002') throw new AuthError(404,'NOT_FOUND','申请不存在');
      if (failure.code==='P0003') throw new AuthError(409,'DECISION_CONFLICT','申请已有最终结果');
      if (failure.code==='42501') throw new AuthError(403,'FORBIDDEN','无权限处理配额');
      throw cause;
    }
  }
}
