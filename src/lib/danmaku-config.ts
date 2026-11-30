/**
 * anericn：弹幕服务地址（部署者通过 DANMAKU_API_URL 环境变量配置）。
 *
 * 地址里带着弹幕服务的访问口令（形如 https://danmu.example.com/<TOKEN>），
 * 不能写进客户端安装包，所以由服务端在登录后下发，见 /api/danmaku/config。
 * 未配置返回 null；取值非法时告警并忽略，不影响站点运行。
 */
export function getDanmakuApiUrl(): string | null {
  const raw = process.env.DANMAKU_API_URL?.trim();
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    console.warn('[LibreTV] DANMAKU_API_URL 不是合法的地址，已忽略');
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    console.warn('[LibreTV] DANMAKU_API_URL 必须以 http:// 或 https:// 开头，已忽略');
    return null;
  }
  return raw.replace(/\/+$/, '');
}
