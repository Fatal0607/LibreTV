import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { GET } from './route';
import { SESSION_COOKIE, signSession } from '@/lib/auth';

/**
 * 弹幕服务地址下发接口单测：登录守卫、未配置、非法配置、正常下发。
 */

function makeRequest(authenticated = true): Request {
  const headers: Record<string, string> = {};
  if (authenticated) headers.cookie = `${SESSION_COOKIE}=${signSession().token}`;
  return new Request('https://local.test/api/danmaku/config', { headers });
}

beforeAll(() => {
  process.env.PASSWORD = 'test-password';
});

afterEach(() => {
  delete process.env.DANMAKU_API_URL;
});

describe('GET /api/danmaku/config', () => {
  it('rejects requests that are not logged in, so the address never leaks', async () => {
    process.env.DANMAKU_API_URL = 'https://danmu.example.com/secret-token';
    const res = await GET(makeRequest(false));
    expect(res.status).toBe(401);
    expect(JSON.stringify(await res.json())).not.toContain('secret-token');
  });

  it('returns null when the address is not configured', async () => {
    const res = await GET(makeRequest());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ baseUrl: null });
  });

  it('returns the configured address without a trailing slash and forbids caching', async () => {
    process.env.DANMAKU_API_URL = ' https://danmu.example.com/secret-token/ ';
    const res = await GET(makeRequest());
    expect(await res.json()).toEqual({ baseUrl: 'https://danmu.example.com/secret-token' });
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('ignores a value that is not an http(s) address', async () => {
    for (const bad of ['not a url', 'ftp://danmu.example.com/x', 'javascript:alert(1)']) {
      process.env.DANMAKU_API_URL = bad;
      const res = await GET(makeRequest());
      expect(await res.json()).toEqual({ baseUrl: null });
    }
  });
});
