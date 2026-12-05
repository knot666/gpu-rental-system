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
  async list(user: Identity, id?: string) {
    this.student(user);
    if (id && !uuid.test(id)) throw new AuthError(404,'NOT_FOUND','镜像不存在');
    if (!id) {
      const rows=await this.db.query<{result:unknown}>('SELECT private_image_library_read($1) AS result',[user.id]);
      return rows.rows[0].result;
    }
    const images=await this.db.query<{image:unknown}>('SELECT private_images_read($1,$2) AS image',[user.id,id]);
    if (!images.rowCount) throw new AuthError(404,'NOT_FOUND','镜像不存在');
    return images.rows[0].image;
  }
  async save(user: Identity, input: unknown, key: unknown) {
    this.student(user);
    if (process.env.ENABLE_INTERNAL_IMAGES !== 'true' || process.env.ENABLE_INTERNAL_RENTAL !== 'true')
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
}
