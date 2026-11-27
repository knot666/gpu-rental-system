-- 受控目录种子；容量父行是后续配置、分配命令共用的锁定点。
CREATE TABLE server_capacity (
  id text PRIMARY KEY CHECK (id ~ '^[a-z][a-z0-9-]{1,31}$'),
  name text NOT NULL UNIQUE CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  gpu_model text NOT NULL CHECK (length(btrim(gpu_model)) BETWEEN 1 AND 100),
  display_order integer NOT NULL UNIQUE,
  on_sale boolean NOT NULL DEFAULT true,
  gpu_total integer NOT NULL CHECK (gpu_total >= 0),
  gpu_occupied integer NOT NULL DEFAULT 0 CHECK (gpu_occupied >= 0 AND gpu_occupied <= gpu_total),
  cpu_total integer NOT NULL CHECK (cpu_total >= 0),
  cpu_occupied integer NOT NULL DEFAULT 0 CHECK (cpu_occupied >= 0 AND cpu_occupied <= cpu_total),
  memory_gib_total integer NOT NULL CHECK (memory_gib_total >= 0),
  memory_gib_occupied integer NOT NULL DEFAULT 0 CHECK (memory_gib_occupied >= 0 AND memory_gib_occupied <= memory_gib_total),
  storage_gib_total integer NOT NULL CHECK (storage_gib_total >= 0),
  storage_gib_occupied integer NOT NULL DEFAULT 0 CHECK (storage_gib_occupied >= 0 AND storage_gib_occupied <= storage_gib_total),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE catalog_price_versions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  server_id text NOT NULL REFERENCES server_capacity(id),
  effective_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  gpu_hourly numeric(12,4) NOT NULL CHECK (gpu_hourly >= 0),
  gpu_daily numeric(12,4) NOT NULL CHECK (gpu_daily >= 0),
  cpu_hourly numeric(12,4) NOT NULL CHECK (cpu_hourly >= 0),
  memory_gib_hourly numeric(12,4) NOT NULL CHECK (memory_gib_hourly >= 0),
  storage_gib_hourly numeric(12,4) NOT NULL CHECK (storage_gib_hourly >= 0),
  UNIQUE (server_id, effective_at)
);
CREATE INDEX catalog_price_current_idx ON catalog_price_versions(server_id, effective_at DESC, id DESC);
INSERT INTO server_capacity (id,name,gpu_model,display_order,gpu_total,gpu_occupied,cpu_total,cpu_occupied,memory_gib_total,memory_gib_occupied,storage_gib_total,storage_gib_occupied) VALUES
 ('s01','Compute S-01','RTX 4090',1,8,5,64,36,256,144,2000,1260),
 ('s02','Compute S-02','H100 SXM',2,4,4,96,48,768,384,4000,2420),
 ('s03','Compute S-03','A100 80GB',3,8,6,128,64,1024,512,6000,3400);
INSERT INTO catalog_price_versions(server_id,gpu_hourly,gpu_daily,cpu_hourly,memory_gib_hourly,storage_gib_hourly) VALUES
 ('s01',8.4,156,.25,.06,.02),('s02',27.6,540,.25,.06,.02),('s03',15.2,300,.25,.06,.02);
CREATE TABLE student_gpu_usage (
  user_id uuid PRIMARY KEY REFERENCES auth_users(id),
  occupied_gpu integer NOT NULL DEFAULT 0 CHECK (occupied_gpu >= 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- 运行账号只读；后续管理命令应走受限函数，不能直接更新容量/价格。
GRANT SELECT ON server_capacity,catalog_price_versions,student_gpu_usage TO gridline_runtime;
