import { Body, Controller, Get, Headers, Param, Post, Req } from '@nestjs/common';
import type { AuthRequest } from '../auth/auth.guard';
import { ImageService } from './image.service';

@Controller('api/v1/student/images')
export class ImageController {
  constructor(private readonly images: ImageService) {}
  @Get() list(@Req() req:AuthRequest) { return this.images.list(req.identity!); }
  @Get(':id') detail(@Req() req:AuthRequest,@Param('id') id:string) { return this.images.list(req.identity!,id); }
  @Post() save(@Req() req:AuthRequest,@Body() body:unknown,@Headers('idempotency-key') key:unknown) {
    return this.images.save(req.identity!,body,key);
  }
  @Post(':id/delete') delete(@Req() req:AuthRequest,@Param('id') id:string,@Body() body:unknown,@Headers('idempotency-key') key:unknown) {
    return this.images.delete(req.identity!,id,body,key);
  }
}

@Controller('api/v1/admin/image-quotas')
export class ImageQuotaController {
  constructor(private readonly images: ImageService) {}
  @Get() accounts(@Req() req:AuthRequest) { return this.images.quotaAccounts(req.identity!); }
  @Post(':userId') set(@Req() req:AuthRequest,@Param('userId') userId:string,@Body() body:unknown,
    @Headers('idempotency-key') key:unknown) { return this.images.setQuota(req.identity!,userId,body,key); }
}
