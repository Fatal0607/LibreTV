import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { getDanmakuApiUrl } from '@/lib/danmaku-config';

export const runtime = 'nodejs';

/**
 * anericn：登录后把弹幕服务地址告诉客户端（移动端 App 用）。
 * 地址里带口令，所以必须登录才给，且不允许任何缓存。未配置时 baseUrl 为 null。
 */
export async function GET(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;
  return NextResponse.json({ baseUrl: getDanmakuApiUrl() }, { headers: { 'Cache-Control': 'no-store' } });
}
