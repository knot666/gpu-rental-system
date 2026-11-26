import { createHash, createHmac, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { isValidAuthPassword, normalizeAuthEmail } from '@gridline/contracts/auth-input.mjs';
import type { Identity, Role } from '@gridline/contracts';
import type { PoolClient } from 'pg';
import { DbService } from '../db/db.service';
import { loadConfig } from '../config';

const SESSION_SECONDS = 8 * 60 * 60;
const LOGIN_SECONDS = 10 * 60;
const SESSION_COOKIE = '__Host-gridline_session';
const LOGIN_COOKIE = '__Host-gridline_login';

export class AuthError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

function digest(value: string): Buffer { return createHash('sha256').update(value).digest(); }
function equal(a: Buffer, b: Buffer): boolean { return a.length === b.length && timingSafeEqual(a, b); }
function cookie(raw: string | undefined, name: string): string | undefined {
  const entry = raw?.split(';').map(x => x.trim()).find(x => x.startsWith(`${name}=`));
  return entry?.slice(name.length + 1);
}
export function sessionCookie(token: string): string { return `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${SESSION_SECONDS}; HttpOnly; Secure; SameSite=Strict`; }
export function loginCookie(token: string): string { return `${LOGIN_COOKIE}=${token}; Path=/; Max-Age=${LOGIN_SECONDS}; HttpOnly; Secure; SameSite=Strict`; }
export function clearSessionCookie(): string { return `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`; }
export function clearLoginCookie(): string { return `${LOGIN_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`; }

interface SessionRow { user_id: string; email: string; role: Role; emergency_access: boolean; token_hash: Buffer; expires_at: Date; revoked_at: Date | null }
interface UserRow { id: string; email: string; password_hash: string; role: Role; disabled_at: Date | null }

@Injectable()
export class AuthService {
  private readonly secret = loadConfig().sessionSecret;
  constructor(private readonly db: DbService) {}
  sessionToken(raw: string | undefined) { return cookie(raw, SESSION_COOKIE); }
  loginToken(raw: string | undefined) { return cookie(raw, LOGIN_COOKIE); }
  csrfForToken(token: string) { return createHmac('sha256', this.secret).update(`csrf:${token}`).digest('base64url'); }
  newLoginToken() { return `${Date.now()}.${randomBytes(32).toString('base64url')}`; }
  validateCsrf(rawCookie: string | undefined, supplied: string | undefined, login: boolean): boolean {
    if (!supplied || supplied.length > 128) return false;
    const token = login ? this.loginToken(rawCookie) : this.sessionToken(rawCookie);
    if (!token) return false;
    if (login) {
      const stamp = Number(token.split('.')[0]);
      if (!Number.isSafeInteger(stamp) || Date.now() - stamp > LOGIN_SECONDS * 1000 || stamp > Date.now()) return false;
    }
    return equal(Buffer.from(supplied), Buffer.from(this.csrfForToken(token)));
  }
  async identity(rawCookie: string | undefined): Promise<{ user: Identity; token: string }> {
    const token = this.sessionToken(rawCookie);
    if (!token || token.length > 128) throw new AuthError(401, 'UNAUTHENTICATED', '请先登录');
    const result = await this.db.query<SessionRow>(`
      SELECT s.user_id,u.email,r.role,s.token_hash,s.expires_at,s.revoked_at,
      (g.user_id IS NOT NULL) AS emergency_access
      FROM auth_sessions s JOIN auth_users u ON u.id=s.user_id
      JOIN auth_user_roles r ON r.user_id=u.id
      LEFT JOIN auth_emergency_grants g ON g.user_id=u.id AND g.revoked_at IS NULL
      WHERE s.token_hash=$1 AND u.disabled_at IS NULL`, [digest(token)]);
    const row = result.rows[0];
    if (!row || row.revoked_at || row.expires_at.getTime() <= Date.now() || !equal(row.token_hash, digest(token))) {
      throw new AuthError(401, 'UNAUTHENTICATED', '会话已失效，请重新登录');
    }
    return { user: { id: row.user_id, email: row.email, role: row.role, emergencyAccess: row.emergency_access }, token };
  }
  private async verifyPassword(password: string, encoded: string): Promise<boolean> {
    const pieces = encoded.split('$');
    if (pieces.length !== 6 || pieces[0] !== 'scrypt') return false;
    const [n, r, p] = pieces.slice(1, 4).map(Number);
    if (n !== 16384 || r !== 8 || p !== 1) return false;
    const salt = Buffer.from(pieces[4], 'base64');
    const expected = Buffer.from(pieces[5], 'base64');
    if (salt.length !== 32 || expected.length !== 64) return false;
    const actual = await new Promise<Buffer>((resolve, reject) => scryptCallback(password, salt, 64, { N: n, r, p, maxmem: 64 * 1024 * 1024 }, (error, derived) => error ? reject(error) : resolve(derived)));
    return equal(actual, expected);
  }
  private async burnUnknownPassword(password: string): Promise<void> {
    await new Promise<Buffer>((resolve, reject) => scryptCallback(password, Buffer.alloc(32), 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, derived) => error ? reject(error) : resolve(derived)));
  }
  private rateKey(kind: string, value: string) { return createHmac('sha256', this.secret).update(`${kind}:${value}`).digest(); }
  // 按摘要排序取两把唯一行锁；检查与占用额度在同一事务中完成。
  private async reserveAttempt(client: PoolClient, key: Buffer, limit: number): Promise<boolean> {
    const result = await client.query(`
      INSERT INTO auth_login_attempts(key_hash,failures,window_started_at,blocked_until)
      VALUES ($1,1,clock_timestamp(),NULL)
      ON CONFLICT (key_hash) DO UPDATE SET
        failures=CASE WHEN auth_login_attempts.window_started_at < clock_timestamp()-interval '15 minutes'
          THEN 1 ELSE auth_login_attempts.failures+1 END,
        window_started_at=CASE WHEN auth_login_attempts.window_started_at < clock_timestamp()-interval '15 minutes'
          THEN clock_timestamp() ELSE auth_login_attempts.window_started_at END,
        blocked_until=CASE
          WHEN auth_login_attempts.window_started_at < clock_timestamp()-interval '15 minutes' THEN NULL
          WHEN auth_login_attempts.failures+1 >= $2 THEN clock_timestamp()+interval '15 minutes'
          ELSE NULL END
      WHERE auth_login_attempts.blocked_until IS NULL OR auth_login_attempts.blocked_until <= clock_timestamp()
      RETURNING failures`, [key, limit]);
    return result.rowCount === 1;
  }
  async login(emailInput: unknown, passwordInput: unknown, ip: string, requestId: string) {
    const email = normalizeAuthEmail(emailInput);
    if (!email || !isValidAuthPassword(passwordInput)) throw new AuthError(400, 'INVALID_INPUT', '输入格式无效');
    const password = passwordInput;
    const accountKey = this.rateKey('account', email);
    const sourceKey = this.rateKey('ip', ip);
    const keys = [{ key: accountKey, limit: 5 }, { key: sourceKey, limit: 100 }]
      .sort((a, b) => Buffer.compare(a.key, b.key));
    const token = randomBytes(48).toString('base64url');
    let outcome: { user: Identity } | null;
    try {
      outcome = await this.db.transaction(async client => {
        for (const entry of keys) {
          if (!await this.reserveAttempt(client, entry.key, entry.limit)) {
            throw new AuthError(429, 'RATE_LIMITED', '尝试过于频繁，请稍后再试');
          }
        }
        const result = await client.query<UserRow>(`SELECT u.id,u.email,u.password_hash,u.disabled_at,r.role
          FROM auth_users u JOIN auth_user_roles r ON r.user_id=u.id WHERE u.email=$1`, [email]);
        const row = result.rows[0];
        if (!row) await this.burnUnknownPassword(password);
        const valid = row ? await this.verifyPassword(password, row.password_hash) : false;
        if (!row || !valid || row.disabled_at) {
          await client.query(`INSERT INTO auth_audit(id,event,target_user_id,target_key_hash,request_id)
            VALUES ($1,'login_failure',$2,$3,$4)`, [randomUUID(), row?.id ?? null, accountKey, requestId]);
          return null;
        }
        const replaced = await client.query('UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE user_id=$1 AND revoked_at IS NULL RETURNING id', [row.id]);
        if (replaced.rowCount) await client.query(`INSERT INTO auth_audit(id,actor_user_id,event,target_user_id,request_id)
          VALUES ($1,$2,'session_replaced',$2,$3)`, [randomUUID(), row.id, requestId]);
        await client.query(`INSERT INTO auth_sessions(id,user_id,token_hash,expires_at)
          VALUES ($1,$2,$3,clock_timestamp()+interval '8 hours')`, [randomUUID(), row.id, digest(token)]);
        await client.query('DELETE FROM auth_login_attempts WHERE key_hash=$1', [accountKey]);
        // 来源额度是事务内预占；成功时只撤销本次占用，保留此前的失败次数。
        await client.query(`UPDATE auth_login_attempts
          SET failures=failures-1, blocked_until=NULL WHERE key_hash=$1 AND failures > 0`, [sourceKey]);
        await client.query(`INSERT INTO auth_audit(id,actor_user_id,event,target_user_id,request_id)
          VALUES ($1,$2,'login_success',$2,$3)`, [randomUUID(), row.id, requestId]);
        const grant = await client.query<{ access: boolean }>(`SELECT EXISTS(
          SELECT 1 FROM auth_emergency_grants WHERE user_id=$1 AND revoked_at IS NULL) AS access`, [row.id]);
        return { user: { id: row.id, email: row.email, role: row.role, emergencyAccess: grant.rows[0].access } };
      });
    } catch (error) {
      if (error instanceof AuthError && error.code === 'RATE_LIMITED') {
        await this.db.query(`INSERT INTO auth_audit(id,event,target_key_hash,request_id)
          VALUES ($1,'login_rate_limited',$2,$3)`, [randomUUID(), accountKey, requestId]);
      }
      throw error;
    }
    if (!outcome) throw new AuthError(401, 'INVALID_CREDENTIALS', '账号或密码错误');
    return { user: outcome.user, token, csrfToken: this.csrfForToken(token) };
  }
  async logout(user: Identity, token: string, requestId: string) {
    await this.db.transaction(async client => {
      const changed = await client.query('UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE token_hash=$1 AND revoked_at IS NULL RETURNING id', [digest(token)]);
      if (changed.rowCount) await client.query('INSERT INTO auth_audit(id,actor_user_id,event,target_user_id,request_id) VALUES ($1,$2,$3,$4,$5)', [randomUUID(), user.id, 'logout', user.id, requestId]);
    });
  }
  assertOwner(user: Identity, ownerId: string) {
    if (user.id !== ownerId) throw new AuthError(404, 'NOT_FOUND', '对象不存在');
  }
  assertAdmin(user: Identity) {
    if (user.role !== 'admin') throw new AuthError(403, 'FORBIDDEN', '无管理员权限');
  }
  assertEmergency(user: Identity) {
    this.assertAdmin(user);
    if (!user.emergencyAccess) throw new AuthError(403, 'EMERGENCY_FORBIDDEN', '未授予紧急权限');
  }
}
