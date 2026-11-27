import { Injectable } from '@nestjs/common';
import type { Identity } from '@gridline/contracts';
import { AuthError } from '../auth/auth.service';
import { DbService } from '../db/db.service';

type Row = { id: string | null; name: string; gpu_model: string; on_sale: boolean; gpu_total: number; gpu_occupied: number;
  cpu_total: number; cpu_occupied: number; memory_gib_total: number; memory_gib_occupied: number;
  storage_gib_total: number; storage_gib_occupied: number; price_version_id: string; price_effective_at: Date;
  gpu_hourly: string; gpu_daily: string; cpu_hourly: string; memory_gib_hourly: string; storage_gib_hourly: string; balance_minor: string; personal_occupied_gpu: number; extra_gpu: number; quota_expires: Date | null; snapshot_at: Date };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const dimension = (total: number, occupied: number) => ({ total, occupied, available: total - occupied });

@Injectable()
export class CatalogService {
  constructor(private readonly db: DbService) {}
  private student(identity: Identity) {
    if (identity.role !== 'student') throw new AuthError(403, 'FORBIDDEN', '仅学生可查看市场');
  }
  async servers(identity: Identity, id?: string) {
    this.student(identity);
    if (id !== undefined && !/^[a-z][a-z0-9-]{1,31}$/.test(id)) throw new AuthError(404, 'NOT_FOUND', '服务器不存在');
    // 单条 SQL 在 PostgreSQL 的同一语句快照读取容量与适用价格。时间由数据库捕获。
    const result = await this.db.query<Row>(`WITH snap AS (SELECT statement_timestamp() AS at)
      SELECT catalog.*,
        snap.at AS snapshot_at,coalesce(w.balance_minor,0)::text AS balance_minor,
        coalesce(u.occupied_gpu,0)::int AS personal_occupied_gpu,coalesce(g.extra_gpu,0)::int AS extra_gpu,g.expires_at AS quota_expires
      FROM snap
      LEFT JOIN LATERAL (
        SELECT c.*,p.id::text AS price_version_id,p.effective_at AS price_effective_at,
          p.gpu_hourly::text,p.gpu_daily::text,p.cpu_hourly::text,p.memory_gib_hourly::text,p.storage_gib_hourly::text
        FROM server_capacity c
        JOIN LATERAL (SELECT * FROM catalog_price_versions p WHERE p.server_id=c.id AND p.effective_at<=snap.at
          ORDER BY p.effective_at DESC,p.id DESC LIMIT 1) p ON true
        WHERE ($1::text IS NULL OR c.id=$1)
        ORDER BY c.display_order
      ) catalog ON true
      LEFT JOIN wallet_accounts w ON w.user_id=$2
      LEFT JOIN student_gpu_usage u ON u.user_id=$2
      LEFT JOIN LATERAL (SELECT extra_gpu,expires_at FROM quota_current_grant($2,snap.at)) g ON true
      ORDER BY catalog.display_order NULLS LAST`, [id ?? null, identity.id]);
    if (id && result.rows[0].id === null) throw new AuthError(404, 'NOT_FOUND', '服务器不存在');
    const servers = result.rows.filter((row): row is Row & { id: string } => row.id !== null)
      .map(row => ({ id: row.id, name: row.name, gpuModel: row.gpu_model, onSale: row.on_sale,
      gpu: dimension(row.gpu_total,row.gpu_occupied), cpu: dimension(row.cpu_total,row.cpu_occupied),
      memoryGiB: dimension(row.memory_gib_total,row.memory_gib_occupied),
      storageGiB: dimension(row.storage_gib_total,row.storage_gib_occupied),
      price: { versionId: row.price_version_id, effectiveAt: row.price_effective_at, gpuHourly: row.gpu_hourly,
        gpuDaily: row.gpu_daily, cpuHourly: row.cpu_hourly, memoryGiBHourly: row.memory_gib_hourly,
        storageGiBHourly: row.storage_gib_hourly }, snapshotAt: row.snapshot_at }));
    const snapshotAt = result.rows[0].snapshot_at;
    return id ? { server: servers[0], snapshotAt } :
      { servers, snapshotAt, mine: { userId: identity.id, baseGpuLimit: 2, extraGpuLimit: result.rows[0].extra_gpu, gpuLimit: 2+result.rows[0].extra_gpu,
        availableGpu: Math.max(0,2+result.rows[0].extra_gpu-result.rows[0].personal_occupied_gpu),
        quotaExpiresAt: result.rows[0].quota_expires, occupiedGpu: result.rows[0].personal_occupied_gpu,
        balanceMinor: result.rows[0].balance_minor, snapshotAt } };
  }
  async mine(identity: Identity, ownerId: string) {
    this.student(identity);
    if (!uuid.test(ownerId) || ownerId !== identity.id) throw new AuthError(403, 'FORBIDDEN', '无权查看其他用户的数据');
    const result = await this.db.query<{ balance_minor: string; occupied_gpu: number; extra_gpu: number; quota_expires: Date | null; snapshot_at: Date }>(
      `WITH snap AS (SELECT statement_timestamp() AS at)
       SELECT coalesce(w.balance_minor,0)::text AS balance_minor,coalesce(u.occupied_gpu,0)::int AS occupied_gpu,coalesce(g.extra_gpu,0)::int AS extra_gpu,g.expires_at AS quota_expires,snap.at AS snapshot_at
       FROM snap LEFT JOIN wallet_accounts w ON w.user_id=$1 LEFT JOIN student_gpu_usage u ON u.user_id=$1
       LEFT JOIN LATERAL (SELECT extra_gpu,expires_at FROM quota_current_grant($1,snap.at)) g ON true`, [ownerId]);
    return { userId: ownerId, baseGpuLimit: 2, extraGpuLimit: result.rows[0].extra_gpu, gpuLimit: 2+result.rows[0].extra_gpu,
      availableGpu: Math.max(0,2+result.rows[0].extra_gpu-result.rows[0].occupied_gpu),
      quotaExpiresAt: result.rows[0].quota_expires, occupiedGpu: result.rows[0].occupied_gpu,
      balanceMinor: result.rows[0].balance_minor, snapshotAt: result.rows[0].snapshot_at };
  }
}
