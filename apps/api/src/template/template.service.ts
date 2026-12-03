import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Identity } from '@gridline/contracts';
import { AuthError } from '../auth/auth.service';
import { DbService } from '../db/db.service';

@Injectable()
export class TemplateService {
  constructor(private readonly db: DbService) {}

  async list(user: Identity) {
    if (user.role !== 'student' && user.role !== 'admin') throw new AuthError(403, 'FORBIDDEN', '无权查看模板');
    const result = await this.db.query<{ template: unknown }>('SELECT rental_templates_read($1) AS template', [user.id]);
    return { templates: result.rows.map(row => row.template) };
  }

  async publish(user: Identity, input: unknown, key: unknown) {
    if (user.role !== 'admin') throw new AuthError(403, 'FORBIDDEN', '仅管理员可发布模板');
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AuthError(400, 'INVALID_INPUT', '模板发布内容无效');
    const body = input as Record<string, unknown>;
    if (Object.keys(body).sort().join(',') !== 'code,reason,title' ||
      typeof key !== 'string' || !/^[\x21-\x7e]{8,128}$/.test(key) ||
      typeof body.code !== 'string' || !/^[a-z][a-z0-9-]{1,31}$/.test(body.code) ||
      typeof body.title !== 'string' || body.title.trim().length < 2 || body.title.trim().length > 120 ||
      typeof body.reason !== 'string' || body.reason.trim().length < 4 || body.reason.trim().length > 500) {
      throw new AuthError(400, 'INVALID_INPUT', '模板代码、标题或发布原因无效');
    }
    try {
      const code=body.code, title=body.title.trim(), reason=body.reason.trim();
      const digest=(value:string)=>createHash('sha256').update(value).digest();
      const result = await this.db.query<{ result: unknown }>('SELECT rental_template_publish($1,$2,$3,$4,$5,$6) AS result',
        [user.id, code, title, reason, digest(key), digest(JSON.stringify({code,title,reason}))]);
      return result.rows[0].result;
    } catch (error) {
      const cause = error as { code?: string; message?: string };
      if (cause.code === '42501') throw new AuthError(403, 'FORBIDDEN', '仅管理员可发布模板');
      if (cause.code === '22023') throw new AuthError(400, 'INVALID_INPUT', cause.message || '模板发布内容无效');
      if (cause.code === '23505') throw new AuthError(409, 'IDEMPOTENCY_CONFLICT', '幂等键已用于不同发布内容');
      throw error;
    }
  }
}
