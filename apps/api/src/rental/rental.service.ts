import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { setTimeout } from 'node:timers/promises';
import type { Identity } from '@gridline/contracts';
import { AuthError } from '../auth/auth.service';
import { DbService } from '../db/db.service';

const digest = (input: string) => createHash('sha256').update(input).digest();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const keyValid = (key: unknown): key is string => typeof key === 'string' && /^[\x21-\x7e]{8,128}$/.test(key);
function student(identity: Identity) {
  if (identity.role !== 'student') throw new AuthError(403, 'FORBIDDEN', '仅学生可操作本人租借');
}
function translated(error: unknown): never {
  const e = error as { code?: string; message?: string };
  if (e.code === '23505') throw new AuthError(409, 'IDEMPOTENCY_CONFLICT', '幂等键已用于不同请求');
  if (e.code === 'P0003' && e.message === 'GPU 配额不足') throw new AuthError(409, 'GPU_QUOTA_EXCEEDED', e.message);
  if (e.code === 'P0003') throw new AuthError(409, 'RESELECT_REQUIRED', e.message || '购买条件已变化');
  if (e.code === 'P0002') throw new AuthError(404, 'NOT_FOUND', e.message || '对象不存在');
  if (e.code === '42501') throw new AuthError(403, 'FORBIDDEN', '无权操作');
  if (e.code === '22023') throw new AuthError(400, 'INVALID_INPUT', e.message || '参数无效');
  if (e.code === '40001' || e.code === '40P01') throw new AuthError(409, 'RETRY_REQUIRED', '临近租借状态持续变化，请稍后重试');
  throw error;
}
@Injectable()
export class RentalService {
  constructor(private readonly db: DbService) {}
  async retentionFailures(user:Identity) {
    if(user.role!=='admin') throw new AuthError(403,'FORBIDDEN','仅管理员可查看保留清理告警');
    const rows=await this.db.query<{failure:unknown}>('SELECT retention_failures_read($1) AS failure',[user.id]);
    return {failures:rows.rows.map(row=>row.failure)};
  }
  async retentionNotices(user:Identity) {
    student(user);
    const rows=await this.db.query<{notice:unknown}>('SELECT retention_notices_read($1) AS notice',[user.id]);
    return {notices:rows.rows.map(row=>row.notice)};
  }
  async retentionInstance(user:Identity,instanceId:string) {
    student(user);
    if(!uuid.test(instanceId)) throw new AuthError(404,'NOT_FOUND','实例不存在');
    const rows=await this.db.query<{result:unknown}>('SELECT retention_instance_read($1,$2) AS result',[user.id,instanceId]);
    if(rows.rows[0]?.result==null) throw new AuthError(404,'NOT_FOUND','实例不存在或不属于本人');
    return rows.rows[0].result;
  }
  async deleteResult(user:Identity,key:unknown) {
    student(user);
    if(!keyValid(key)) throw new AuthError(400,'INVALID_INPUT','幂等键无效');
    const rows=await this.db.query<{result:unknown}>('SELECT retention_delete_result($1,$2) AS result',[user.id,digest(key)]);
    if(rows.rows[0]?.result==null) throw new AuthError(404,'NOT_FOUND','尚无已提交删除结果，请使用原键查询或重试');
    return rows.rows[0].result;
  }
  async deleteRetained(user:Identity,instanceId:string,input:unknown,key:unknown) {
    student(user);
    if(!uuid.test(instanceId)) throw new AuthError(404,'NOT_FOUND','实例不存在');
    if(!keyValid(key)||!input||typeof input!=='object'||Array.isArray(input)||
      (input as {confirm?:unknown}).confirm!==true)
      throw new AuthError(400,'INVALID_INPUT','请确认删除后数据不可恢复，并提供有效幂等键');
    try {
      const rows=await this.retry(()=>this.db.query<{result:unknown}>(
        'SELECT retention_delete($1,$2,$3,$4) AS result',
        [user.id,instanceId,digest(key),digest(JSON.stringify({instanceId,confirm:true}))]));
      return rows.rows[0].result;
    } catch(error){translated(error);}
  }
  private async retry<T>(execute:()=>Promise<T>):Promise<T> {
    for(let attempt=0;;attempt++)try{return await execute();}
    catch(error){if(attempt>=2||!['40P01','40001'].includes((error as {code?:string}).code??''))throw error;
      await setTimeout(20*(attempt+1));}
  }
  async incidents(user:Identity) {
    if(user.role!=='admin')throw new AuthError(403,'FORBIDDEN','仅管理员可查看账务责任事件');
    const rows=await this.db.query<{rental_incident_read:unknown}>('SELECT rental_incident_read($1)',[user.id]);
    return {incidents:rows.rows.map(row=>row.rental_incident_read)};
  }
  async incidentAction(user:Identity,id:string,action:'ack'|'retry',input:unknown) {
    if(user.role!=='admin')throw new AuthError(403,'FORBIDDEN','仅管理员可处置账务责任事件');
    if(!uuid.test(id)||!input||typeof input!=='object'||typeof (input as {reason?:unknown}).reason!=='string'||
      ((input as {reason:string}).reason.trim().length<4||(input as {reason:string}).reason.trim().length>500))
      throw new AuthError(400,'INVALID_INPUT','事件和处置说明无效');
    try { const result=await this.retry(()=>this.db.query<{result:unknown}>(`SELECT rental_incident_${action}($1,$2,$3) AS result`,
      [user.id,id,(input as {reason:string}).reason]));return result.rows[0].result; }
    catch(error){translated(error);}
  }
  async quote(user: Identity, server: string, query: Record<string, string>) {
    student(user);
    const mode = query.mode ?? 'hour';
    if (mode !== 'hour' && mode !== 'day' && mode !== 'none') throw new AuthError(400,'INVALID_INPUT','租借方式无效');
    if (mode === 'none' && query.days !== undefined) throw new AuthError(400,'INVALID_INPUT','独立无卡不接受租期天数');
    const spec = this.spec(query,mode);
    const days = mode === 'day' ? this.dayCount(query.days) : null;
    if (query.templateVersionId !== undefined && (typeof query.templateVersionId !== 'string' || !/^[1-9]\d{0,15}$/.test(query.templateVersionId)))
      throw new AuthError(400,'INVALID_INPUT','请选择已发布的环境模板版本');
    if (query.imageId !== undefined && (!uuid.test(query.imageId) || query.templateVersionId === undefined))
      throw new AuthError(400,'INVALID_INPUT','镜像来源及模板版本无效');
    if (query.imageId !== undefined && process.env.ENABLE_INTERNAL_IMAGES !== 'true' &&
      !(process.env.ENABLE_PUBLIC_IMAGES === 'true' && process.env.ENABLE_PUBLIC_IMAGE_RENTAL === 'true'))
      throw new AuthError(403,'IMAGE_NOT_OPEN','个人镜像使用仅在隔离内部验收环境开放');
    try {
      if (query.imageId !== undefined) {
        const owned=await this.db.query<{owned:boolean}>('SELECT image_source_owned($1,$2,true) AS owned',[user.id,query.imageId]);
        if (!owned.rows[0]?.owned) throw new AuthError(404,'NOT_FOUND','镜像不存在或不属于本人');
      }
      if (query.imageId !== undefined) await this.db.query('SELECT image_bill($1)',[user.id]);
      const result = query.imageId !== undefined
        ? await this.db.query<{ rental_quote: unknown }>('SELECT rental_quote($1,$2,$3,$4,$5,$6,$7::integer,$8::bigint,$9::uuid)',[user.id,server,...spec,days,query.templateVersionId,query.imageId])
        : query.templateVersionId === undefined
        ? await this.db.query<{ rental_quote: unknown }>('SELECT rental_quote($1,$2,$3,$4,$5,$6,$7::integer)',[user.id,server,...spec,days])
        : await this.db.query<{ rental_quote: unknown }>('SELECT rental_quote($1,$2,$3,$4,$5,$6,$7::integer,$8::bigint)',[user.id,server,...spec,days,query.templateVersionId]);
      return result.rows[0].rental_quote;
    } catch (error) { translated(error); }
  }
  private spec(input: Record<string, unknown>, mode: string): [number, number, number, number] {
    const dimensions = ['gpu','cpu','memoryGiB','storageGiB'] as const;
    return dimensions.map(name => {
      const raw = input[name];
      const value = typeof raw === 'string' && /^(0|[1-9]\d*)$/.test(raw) ? Number(raw) : raw;
      if (!Number.isSafeInteger(value) || Number(value) < (name === 'gpu' && mode === 'none' ? 0 : 1) || Number(value) > 1000000 ||
        (name === 'gpu' && mode === 'none' && Number(value) !== 0)) {
        throw new AuthError(400,'INVALID_INPUT',`${name} 必须为正整数`);
      }
      return Number(value);
    }) as [number, number, number, number];
  }
  private dayCount(raw: unknown): number {
    const days = typeof raw === 'string' && /^[1-9]\d{0,2}$/.test(raw) ? Number(raw) : raw;
    if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > 365) {
      throw new AuthError(400,'INVALID_INPUT','日租天数须为 1 至 365 的整数');
    }
    return days;
  }
  async purchase(user: Identity, input: unknown, key: unknown) {
    student(user);
    if (!keyValid(key) || !input || typeof input !== 'object' || Array.isArray(input)) throw new AuthError(400,'INVALID_INPUT','购买输入或幂等键无效');
    const body = input as Record<string, unknown>;
    const publicImageRental = body.imageId !== undefined && process.env.ENABLE_PUBLIC_IMAGES === 'true' && process.env.ENABLE_PUBLIC_IMAGE_RENTAL === 'true';
    if (process.env.ENABLE_INTERNAL_RENTAL !== 'true' && !publicImageRental) throw new AuthError(403,'RENTAL_NOT_OPEN','租借入口尚未开放');
    if ((body.mode !== 'hour' && body.mode !== 'day' && body.mode !== 'none') || typeof body.serverId !== 'string' || !/^[a-z][a-z0-9-]{1,31}$/.test(body.serverId) ||
      typeof body.priceVersionId !== 'string' || !/^[1-9]\d{0,15}$/.test(body.priceVersionId) ||
      typeof body.templateVersionId !== 'string' || !/^[1-9]\d{0,15}$/.test(body.templateVersionId)) {
      throw new AuthError(400,'INVALID_INPUT','租借方式、服务器或报价版本无效');
    }
    const days = body.mode === 'day' ? this.dayCount(body.days) : null;
    if (body.mode === 'none' && body.days !== undefined) throw new AuthError(400,'INVALID_INPUT','独立无卡不接受租期天数');
    if (days !== null && process.env.ENABLE_INTERNAL_DAILY_RENTAL !== 'true') {
      throw new AuthError(403,'RENTAL_NOT_OPEN','日租仅在单独启用的内部验收环境开放');
    }
    if (body.imageId !== undefined && (typeof body.imageId !== 'string' || !uuid.test(body.imageId)))
      throw new AuthError(400,'INVALID_INPUT','镜像来源无效');
    if (body.imageId !== undefined && process.env.ENABLE_INTERNAL_IMAGES !== 'true' && !publicImageRental)
      throw new AuthError(403,'IMAGE_NOT_OPEN','个人镜像使用仅在隔离内部验收环境开放');
    const [gpu,cpu,memory,storage] = this.spec(body,body.mode as string);
    const draft = { mode:body.mode,serverId:body.serverId,gpu,cpu,memoryGiB:memory,storageGiB:storage,
      priceVersionId:body.priceVersionId,templateVersionId:body.templateVersionId,
      ...(body.imageId===undefined?{}:{imageId:body.imageId}) };
    const request = days === null ? draft : { ...draft,days };
    try {
      const keyHash=digest(key),requestHash=digest(JSON.stringify(request));
      if (body.imageId !== undefined) {
        const replay=await this.db.query<{result:unknown}>('SELECT rental_purchase_replay($1,$2,$3) AS result',[user.id,keyHash,requestHash]);
        if(replay.rows[0]?.result!=null)return replay.rows[0].result;
      }
      if (body.imageId !== undefined) {
        const owned=await this.db.query<{owned:boolean}>('SELECT image_source_owned($1,$2,true) AS owned',[user.id,body.imageId]);
        if (!owned.rows[0]?.owned) throw new AuthError(404,'NOT_FOUND','镜像不存在或不属于本人');
      }
      if (body.imageId !== undefined) await this.db.query('SELECT image_bill($1)',[user.id]);
      const result = await this.retry(()=>this.db.query<{ rental_purchase: unknown }>(
        body.imageId===undefined
          ? 'SELECT rental_purchase($1,$2,$3,$4,$5,$6,$7::bigint,$8::bigint,$9,$10,$11::integer)'
          : 'SELECT rental_purchase($1,$2,$3,$4,$5,$6,$7::bigint,$8::bigint,$9,$10,$11::integer,NULL::uuid,$12::uuid)',
        [user.id,body.serverId,gpu,cpu,memory,storage,body.priceVersionId,body.templateVersionId,keyHash,requestHash,days,...(body.imageId===undefined?[]:[body.imageId])]));
      return result.rows[0].rental_purchase;
    } catch (error) { translated(error); }
  }
  async purchaseResult(user: Identity, key: unknown) {
    student(user);
    if (!keyValid(key)) throw new AuthError(400,'INVALID_INPUT','幂等键无效');
    const result = await this.db.query<{ result: unknown }>('SELECT rental_purchase_result($1,$2) AS result',[user.id,digest(key)]);
    if (result.rows[0]?.result == null) throw new AuthError(404,'NOT_FOUND','尚无已提交结果，请使用原键重试');
    return result.rows[0].result;
  }
  async restoreQuote(user: Identity, instanceId: string, query: Record<string,string>) {
    student(user);
    if (!uuid.test(instanceId)) throw new AuthError(404,'NOT_FOUND','原实例不存在');
    const mode=query.mode??'hour';
    if (mode!=='hour'&&mode!=='day'&&mode!=='none') throw new AuthError(400,'INVALID_INPUT','租借方式无效');
    if (mode==='none'&&query.days!==undefined) throw new AuthError(400,'INVALID_INPUT','独立无卡不接受租期天数');
    const [gpu,cpu,memory,storage]=this.spec(query,mode);
    const days=mode==='day'?this.dayCount(query.days):null;
    try {
      const result=await this.db.query<{result:unknown}>(
        'SELECT rental_restore_quote($1,$2,$3,$4,$5,$6,$7::integer) AS result',
        [user.id,instanceId,gpu,cpu,memory,storage,days]);
      return result.rows[0].result;
    } catch(error){translated(error);}
  }
  async restoreResult(user:Identity,key:unknown){
    student(user);
    if(!keyValid(key)) throw new AuthError(400,'INVALID_INPUT','幂等键无效');
    const result=await this.db.query<{result:unknown}>('SELECT rental_restore_result($1,$2) AS result',[user.id,digest(key)]);
    if(result.rows[0]?.result==null) throw new AuthError(404,'NOT_FOUND','尚无已提交恢复结果，请使用原键重试');
    return result.rows[0].result;
  }
  async restore(user:Identity,instanceId:string,input:unknown,key:unknown) {
    student(user);
    if(process.env.ENABLE_INTERNAL_RENTAL!=='true') throw new AuthError(403,'RENTAL_NOT_OPEN','租借入口尚未开放');
    if(!uuid.test(instanceId)) throw new AuthError(404,'NOT_FOUND','原实例不存在');
    if(!keyValid(key)||!input||typeof input!=='object'||Array.isArray(input)) throw new AuthError(400,'INVALID_INPUT','恢复输入或幂等键无效');
    const body=input as Record<string,unknown>;
    if((body.mode!=='hour'&&body.mode!=='day'&&body.mode!=='none')||
      typeof body.priceVersionId!=='string'||!/^\d{1,16}$/.test(body.priceVersionId)||
      typeof body.templateVersionId!=='string'||!/^\d{1,16}$/.test(body.templateVersionId))
      throw new AuthError(400,'INVALID_INPUT','租借方式或报价版本无效');
    const days=body.mode==='day'?this.dayCount(body.days):null;
    if(body.mode==='none'&&body.days!==undefined) throw new AuthError(400,'INVALID_INPUT','独立无卡不接受租期天数');
    if(days!==null&&process.env.ENABLE_INTERNAL_DAILY_RENTAL!=='true') throw new AuthError(403,'RENTAL_NOT_OPEN','日租入口尚未开放');
    const [gpu,cpu,memory,storage]=this.spec(body,body.mode as string);
    const request={instanceId,mode:body.mode,gpu,cpu,memoryGiB:memory,storageGiB:storage,
      priceVersionId:body.priceVersionId,templateVersionId:body.templateVersionId,...(days===null?{}:{days})};
    try {
      const result=await this.retry(()=>this.db.query<{result:unknown}>(
        'SELECT rental_restore($1,$2,$3,$4,$5,$6,$7::bigint,$8::bigint,$9,$10,$11::integer) AS result',
        [user.id,instanceId,gpu,cpu,memory,storage,body.priceVersionId,body.templateVersionId,digest(key),digest(JSON.stringify(request)),days]));
      return result.rows[0].result;
    } catch(error){translated(error);}
  }
  async list(user: Identity, id?: string) {
    student(user);
    if (id && !uuid.test(id)) throw new AuthError(404,'NOT_FOUND','订单不存在');
    const rows = await this.db.query<{ rental_read: unknown }>('SELECT rental_read($1,$2) AS rental_read',[user.id,id ?? null]);
    if (id && !rows.rowCount) throw new AuthError(404,'NOT_FOUND','订单不存在');
    return id ? rows.rows[0].rental_read : { rentals: rows.rows.map(row => row.rental_read) };
  }
  async switchRuntime(user: Identity, id: string, input: unknown, key: unknown) {
    student(user);
    if (!uuid.test(id)) throw new AuthError(404, 'NOT_FOUND', '订单不存在');
    if (process.env.ENABLE_INTERNAL_RENTAL !== 'true' || process.env.ENABLE_INTERNAL_DAILY_RENTAL !== 'true') {
      throw new AuthError(403, 'RENTAL_NOT_OPEN', '日租仅在单独启用的内部验收环境开放');
    }
    if (!keyValid(key) || !input || typeof input !== 'object' || Array.isArray(input)) {
      throw new AuthError(400, 'INVALID_INPUT', '运行态切换输入或幂等键无效');
    }
    const { runState, runtimeVersion } = input as { runState?: unknown; runtimeVersion?: unknown };
    if ((runState !== 'gpu_running' && runState !== 'cpu_running' && runState !== 'stopped') ||
      typeof runtimeVersion !== 'string' || !/^[1-9]\d{0,18}$/.test(runtimeVersion) ||
      BigInt(runtimeVersion) > 9223372036854775807n) {
      throw new AuthError(400, 'INVALID_INPUT', '运行状态或版本无效');
    }
    const request = digest(JSON.stringify({ id, runState, runtimeVersion }));
    try {
      const { rows } = await this.retry(() => this.db.query<{ result: unknown }>(
        'SELECT rental_switch_runtime($1,$2,$3,$4::bigint,$5,$6) AS result',
        [user.id, id, runState, runtimeVersion, digest(key), request]));
      return rows[0].result;
    } catch (error) { translated(error); }
  }
  async dailyEndQuote(user: Identity, id: string) {
    student(user);
    if (!uuid.test(id)) throw new AuthError(404, 'NOT_FOUND', '订单不存在');
    try {
      const { rows } = await this.db.query<{ result: unknown }>(
        'SELECT rental_day_end_quote($1,$2) AS result', [user.id,id]);
      return rows[0].result;
    } catch (error) { translated(error); }
  }
  async endResult(user: Identity,key: unknown) {
    student(user);if(!keyValid(key))throw new AuthError(400,'INVALID_INPUT','幂等键无效');
    const row=await this.db.query<{result:unknown}>('SELECT rental_end_result($1,$2) AS result',[user.id,digest(key)]);
    if(row.rows[0]?.result==null)throw new AuthError(404,'NOT_FOUND','尚无已提交结束结果');
    return row.rows[0].result;
  }
  async end(user: Identity, id: string,input:unknown,key:unknown) {
    student(user);
    if (!uuid.test(id)) throw new AuthError(404,'NOT_FOUND','订单不存在');
    if(!keyValid(key)||!input||typeof input!=='object'||Array.isArray(input))throw new AuthError(400,'INVALID_INPUT','结束输入或幂等键无效');
    const reason=(input as {reason?:unknown}).reason??'shutdown';
    if(reason!=='shutdown'&&reason!=='terminate')throw new AuthError(400,'INVALID_INPUT','结束原因无效');
    try {
      const rows = await this.retry(()=>this.db.query<{ rental_advance: unknown }>('SELECT rental_end_request($1,$2,$3,$4,$5) AS rental_advance',
        [user.id,id,reason,digest(key),digest(JSON.stringify({userId:user.id,id,reason}))]));
      return rows.rows[0].rental_advance;
    } catch (error) { translated(error); }
  }
}
