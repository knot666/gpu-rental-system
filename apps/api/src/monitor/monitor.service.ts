import { Injectable } from '@nestjs/common';
import { AuthError } from '../auth/auth.service';
import type { Identity } from '@gridline/contracts';
import { DbService } from '../db/db.service';

@Injectable()
export class MonitorService {
  constructor(private readonly db: DbService) {}
  async read(user: Identity, rentalId: string) {
    if (user.role !== 'student' || !/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(rentalId)) {
      throw new AuthError(404, 'NOT_FOUND', '订单不存在');
    }
    try {
      const result = await this.db.query<{ monitor_read: unknown }>('SELECT monitor_read($1,$2) AS monitor_read', [user.id,rentalId]);
      return result.rows[0].monitor_read;
    } catch (error) {
      if ((error as {code?: string}).code === 'P0002') throw new AuthError(404, 'NOT_FOUND', '订单不存在');
      throw error;
    }
  }
  async alerts(user: Identity) {
    if (user.role !== 'admin') throw new AuthError(403,'FORBIDDEN','需要管理员权限');
    const result = await this.db.query<{monitor_alert_read:unknown}>('SELECT monitor_alert_read($1) AS monitor_alert_read',[user.id]);
    return {alerts:result.rows.map(row=>row.monitor_alert_read)};
  }
}
