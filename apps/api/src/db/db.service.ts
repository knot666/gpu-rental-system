import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Pool, PoolClient, QueryResultRow } from 'pg';
import { loadConfig } from '../config';

@Injectable()
export class DbService implements OnModuleDestroy, OnModuleInit {
  readonly pool = new Pool({ connectionString: loadConfig().databaseUrl, max: 10 });
  async onModuleInit() {
    const result = await this.pool.query<{ safe: boolean }>(`
      SELECT pg_has_role(current_user, 'gridline_runtime', 'USAGE')
        AND NOT r.rolsuper AND NOT r.rolcreatedb AND NOT r.rolcreaterole
        AND NOT r.rolreplication AND NOT r.rolbypassrls
        AND NOT pg_has_role(current_user, c.relowner, 'MEMBER')
        AND NOT has_table_privilege(current_user, 'auth_audit', 'TRUNCATE') AS safe
      FROM pg_roles r JOIN pg_class c ON c.oid = 'auth_audit'::regclass
      WHERE r.rolname = current_user`);
    if (!result.rows[0]?.safe) throw new Error('DATABASE_URL 必须使用受限的 API 运行账号，不能使用迁移账号');
  }
  query<T extends QueryResultRow>(sql: string, values: unknown[] = []) { return this.pool.query<T>(sql, values); }
  async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }
  async onModuleDestroy() { await this.pool.end(); }
}
