import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Identity } from '@gridline/contracts';
import { AuthError } from '../auth/auth.service';
import { DbService } from '../db/db.service';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const keyValid = (key: unknown): key is string => typeof key === 'string' && /^[\x21-\x7e]{8,128}$/.test(key);
const digest = (value: string) => createHash('sha256').update(value).digest();

@Injectable()
export class ImageService {
  constructor(private readonly db: DbService) {}
  private student(user: Identity) {
    if (user.role !== 'student') throw new AuthError(403, 'FORBIDDEN', '仅学生可查看本人镜像');
  }
  private admin(user: Identity) {
    if (user.role !== 'admin') throw new AuthError(403, 'FORBIDDEN', '仅管理员可管理镜像额度');
  }
  private imageWritesOpen() {
    return process.env.ENABLE_PUBLIC_IMAGES === 'true' || process.env.ENABLE_INTERNAL_IMAGES === 'true';
  }
  private mapError(error: unknown): never {
    const cause=error as {code?:string;message?:string};
    if(cause.code==='23505')throw new AuthError(409,'IDEMPOTENCY_CONFLICT','幂等键已用于不同请求');
    if(cause.code==='P0002')throw new AuthError(404,'NOT_FOUND','对象不存在');
    if(cause.code==='P0003')throw new AuthError(409,'IMAGE_REJECTED',cause.message||'镜像操作条件已变化');
    if(cause.code==='42501')throw new AuthError(403,'FORBIDDEN','无权操作镜像');
    if(cause.code==='22023')throw new AuthError(400,'INVALID_INPUT',cause.message||'参数无效');
    if(cause.code==='40001'||cause.code==='40P01')throw new AuthError(409,'RETRY_REQUIRED','镜像状态已变化，请重试');
    throw error;
  }
  async list(user: Identity, id?: string) {
    this.student(user);
    if (id && !uuid.test(id)) throw new AuthError(404,'NOT_FOUND','镜像不存在');
    if (!id) {
      const rows=await this.db.query<{result:unknown}>('SELECT private_image_library_read($1) AS result',[user.id]);
      const result=rows.rows[0].result as {account:Record<string,unknown>};
      result.account.writesOpen=this.imageWritesOpen() && (process.env.ENABLE_INTERNAL_RENTAL === 'true' || process.env.ENABLE_PUBLIC_IMAGES === 'true');
      result.account.notice=result.account.writesOpen?'个人镜像保存与删除已开放；使用取决于租借模式门禁':'个人镜像写入未开放';
      return result;
    }
    const images=await this.db.query<{image:unknown}>('SELECT private_images_read($1,$2) AS image',[user.id,id]);
    if (!images.rowCount) throw new AuthError(404,'NOT_FOUND','镜像不存在');
    return images.rows[0].image;
  }
  async save(user: Identity, input: unknown, key: unknown) {
    this.student(user);
    if (!this.imageWritesOpen() || (process.env.ENABLE_INTERNAL_RENTAL !== 'true' && process.env.ENABLE_PUBLIC_IMAGES !== 'true'))
      throw new AuthError(403,'IMAGE_NOT_OPEN','个人镜像保存仅在隔离内部验收环境开放');
    if (!input || typeof input !== 'object' || Array.isArray(input) || !keyValid(key))
      throw new AuthError(400,'INVALID_INPUT','镜像名称、实例或幂等键无效');
    const body=input as Record<string,unknown>;
    if (Object.keys(body).sort().join(',')!=='instanceId,name' ||
      typeof body.instanceId!=='string' || !uuid.test(body.instanceId) ||
      typeof body.name!=='string' || body.name.trim().length<2 || body.name.trim().length>120)
      throw new AuthError(400,'INVALID_INPUT','镜像名称或来源实例无效');
    try {
      const keyHash=digest(key),requestHash=digest(JSON.stringify({instanceId:body.instanceId,name:body.name.trim()}));
      const replay=await this.db.query<{result:unknown}>('SELECT private_image_save_replay($1,$2,$3) AS result',[user.id,keyHash,requestHash]);
      if(replay.rows[0]?.result!=null)return replay.rows[0].result;
      const owned=await this.db.query<{owned:boolean}>('SELECT image_source_owned($1,$2,false) AS owned',[user.id,body.instanceId]);
      if (!owned.rows[0]?.owned) throw new AuthError(404,'NOT_FOUND','来源实例不存在或不属于本人');
      // Rental renewals commit before the image account and wallet are locked.
      await this.db.query('SELECT image_bill($1)', [user.id]);
      const rows=await this.db.query<{result:unknown}>('SELECT private_image_save($1,$2,$3,$4,$5) AS result',
        [user.id,body.instanceId,body.name.trim(),keyHash,requestHash]);
      return rows.rows[0].result;
    } catch(error) {
      const cause=error as {code?:string;message?:string};
      if(cause.code==='23505')throw new AuthError(409,'IDEMPOTENCY_CONFLICT','幂等键已用于不同请求');
      if(cause.code==='P0002')throw new AuthError(404,'NOT_FOUND',cause.message||'来源实例不存在');
      if(cause.code==='P0003')throw new AuthError(409,'IMAGE_SAVE_REJECTED',cause.message||'镜像保存条件已变化');
      if(cause.code==='42501')throw new AuthError(403,'FORBIDDEN','无权保存镜像');
      if(cause.code==='22023')throw new AuthError(400,'INVALID_INPUT',cause.message||'参数无效');
      throw error;
    }
  }
  async delete(user: Identity, id: string, input: unknown, key: unknown) {
    this.student(user);
    if (!this.imageWritesOpen() || (process.env.ENABLE_INTERNAL_RENTAL !== 'true' && process.env.ENABLE_PUBLIC_IMAGES !== 'true'))
      throw new AuthError(403,'IMAGE_NOT_OPEN','个人镜像删除尚未开放');
    if (!uuid.test(id) || !keyValid(key) || !input || typeof input!=='object' || Array.isArray(input) ||
      Object.keys(input).join(',')!=='confirm' || (input as {confirm?:unknown}).confirm!==true)
      throw new AuthError(400,'INVALID_INPUT','请确认删除镜像并提供幂等键');
    const keyHash=digest(key),requestHash=digest(JSON.stringify({imageId:id,confirm:true}));
    try {
      const prior=await this.db.query<{result:{status:string}|null}>('SELECT private_image_delete_replay($1,$2,$3) AS result',[user.id,keyHash,requestHash]);
      if(prior.rows[0]?.result) {
        if(prior.rows[0].result.status==='denied')throw new AuthError(404,'NOT_FOUND','镜像不存在');
        return prior.rows[0].result;
      }
      const rows=await this.db.query<{result:{status:string}}> ('SELECT private_image_delete($1,$2,$3,$4) AS result',[user.id,id,keyHash,requestHash]);
      if(rows.rows[0].result.status==='denied')throw new AuthError(404,'NOT_FOUND','镜像不存在');
      return rows.rows[0].result;
    } catch(error) { this.mapError(error); }
  }
  async quotaAccounts(user: Identity) {
    this.admin(user);
    const rows=await this.db.query<{result:unknown}>('SELECT image_quota_accounts($1) AS result',[user.id]);
    return rows.rows[0].result;
  }
  async setQuota(user: Identity, targetId:string, input:unknown, key:unknown) {
    this.admin(user);
    if(!uuid.test(targetId)||!keyValid(key)||!input||typeof input!=='object'||Array.isArray(input))
      throw new AuthError(400,'INVALID_INPUT','额度、原因或幂等键无效');
    const body=input as Record<string,unknown>;
    if(Object.keys(body).sort().join(',')!=='quotaGiB,reason'||!Number.isInteger(body.quotaGiB)||
      (body.quotaGiB as number)<0||(body.quotaGiB as number)>1000000||typeof body.reason!=='string'||
      body.reason.trim().length<2||body.reason.trim().length>500)
      throw new AuthError(400,'INVALID_INPUT','额度或原因无效');
    const quota=body.quotaGiB as number,reason=(body.reason as string).trim();
    const keyHash=digest(key),requestHash=digest(JSON.stringify({targetId,quotaGiB:quota,reason}));
    try {
      const prior=await this.db.query<{result:unknown}>('SELECT image_quota_replay($1,$2,$3) AS result',[user.id,keyHash,requestHash]);
      if(prior.rows[0]?.result)return prior.rows[0].result;
      const rows=await this.db.query<{result:unknown}>('SELECT image_quota_set($1,$2,$3,$4,$5,$6) AS result',
        [user.id,targetId,quota,reason,keyHash,requestHash]);
      return rows.rows[0].result;
    } catch(error) { this.mapError(error); }
  }
}
