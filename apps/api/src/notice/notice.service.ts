import { Injectable } from '@nestjs/common';
import type { Identity } from '@gridline/contracts';
import { AuthError } from '../auth/auth.service';
import { DbService } from '../db/db.service';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

@Injectable()
export class NoticeService {
  constructor(private readonly db: DbService) {}
  private authorize(user: Identity, audience: 'student' | 'admin') {
    if (user.role !== audience) throw new AuthError(403, 'FORBIDDEN', '通知无权限');
  }
  async unreadCount(user: Identity, audience: 'student' | 'admin') {
    this.authorize(user, audience);
    try {
      const result = await this.db.query<{ count: string }>(
        'SELECT notice_unread_count($1,$2) AS count', [user.id, audience]);
      return { unreadCount: Number(result.rows[0].count) };
    } catch (error) {
      if ((error as { code?: string })?.code === '42501') throw new AuthError(403, 'FORBIDDEN', '通知无权限');
      throw error;
    }
  }
  async list(user: Identity, audience: 'student' | 'admin', after?: string) {
    this.authorize(user, audience);
    if (after !== undefined) await this.detail(user, audience, after);
    const result = await this.db.query<{ notice_read: { id: string } }>(
      'SELECT notice_read($1,$2,NULL,$3) AS notice_read', [user.id,audience,after ?? null]);
    const notices = result.rows.map(row => row.notice_read);
    return { notices, nextCursor: notices.length === 100 ? notices[99].id : null };
  }
  async detail(user: Identity, audience: 'student' | 'admin', id: string) {
    this.authorize(user, audience);
    if (!uuid.test(id)) throw new AuthError(404, 'NOT_FOUND', '通知不存在');
    const result = await this.db.query<{ notice_read: unknown }>('SELECT notice_read($1,$2,$3) AS notice_read', [user.id,audience,id]);
    if (!result.rows.length) throw new AuthError(404, 'NOT_FOUND', '通知不存在');
    return result.rows[0].notice_read;
  }
  async read(user: Identity, audience: 'student' | 'admin', id: string, body: unknown) {
    this.authorize(user, audience);
    if (!uuid.test(id) || !body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 0)
      throw new AuthError(404, 'NOT_FOUND', '通知不存在');
    const result = await this.db.query<{ done: boolean }>('SELECT notice_mark_read($1,$2,$3) AS done', [user.id,audience,id]);
    if (!result.rows[0]?.done) throw new AuthError(404, 'NOT_FOUND', '通知不存在');
    return this.detail(user,audience,id);
  }
  async failures(user: Identity) {
    this.authorize(user, 'admin');
    const result = await this.db.query<{ notice_failures_read: unknown }>('SELECT notice_failures_read($1) AS notice_failures_read', [user.id]);
    return { failures: result.rows.map(row => row.notice_failures_read) };
  }
}
