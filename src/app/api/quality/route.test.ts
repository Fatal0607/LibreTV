/**
 * 批量画质探测接口单测：同 URL + detail + 影片的并发请求要合并成一次上游探测，
 * 但结果仍按各自条目的 sourceKey 返回（直接按 cacheKey 去重会把另一个源的徽章吞掉）。
 * 上游与鉴权一律 mock，不产生网络请求。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';
import type { QualityProbeResult } from '@/lib/types';

const state = vi.hoisted(() => ({
  /** 模拟 probeQuality 调用次数：用来断言「合并成一次」 */
  calls: 0,
  /** 模拟 probeQuality 抛异常（客户端断开） */
  abort: false,
  /** 模拟探测结果的高度：用来断言「重测拿到的是新结论」 */
  height: 1080,
  /** 模拟探测失败（源站超时等）：probeQuality 正常返回一条带 error 的结果 */
  error: undefined as string | undefined,
  /** 内存缓存，模拟 fetch-utils 内的 getCache/setCache */
  cache: new Map<string, { value: unknown; expiresAt: number }>(),
}));

vi.mock('@/lib/api-guard', () => ({
  // 接口鉴权在本测试范围内不关心，假装放行
  guardRequest: vi.fn(() => null),
}));

vi.mock('@/lib/fetch-utils', () => ({
  getCache: <T,>(key: string): T | undefined => {
    const hit = state.cache.get(key);
    return hit && hit.expiresAt > Date.now() ? (hit.value as T) : undefined;
  },
  setCache: (key: string, value: unknown, ttlMs: number) => {
    state.cache.set(key, { value, expiresAt: Date.now() + ttlMs });
  },
}));

vi.mock('@/lib/quality-probe', () => ({
  probeQuality: vi.fn(async () => {
    state.calls++;
    if (state.abort) throw new DOMException('aborted', 'AbortError');
    if (state.error) return { sourceKey: 'mock', vodId: 'mock', error: state.error };
    return { sourceKey: 'mock', vodId: 'mock', height: state.height };
  }),
}));

const item = (key: string, url: string, id = '1') => ({
  source: { key, name: key, url },
  id,
});

function post(items: unknown[], query = ''): Request {
  return new Request(`https://local.test/api/quality${query}`, {
    method: 'POST',
    body: JSON.stringify({ items }),
  });
}

beforeEach(() => {
  state.calls = 0;
  state.abort = false;
  state.height = 1080;
  state.error = undefined;
  state.cache.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('POST /api/quality', () => {
  it('同 URL + detail + 影片的多条请求合并成一次上游探测，但结果按各自 sourceKey 返回', async () => {
    // 同一份资源挂了两个源（订阅 + 自定义常见），url 与 id 相同、sourceKey 不同
    const res = await POST(post([item('a', 'https://s.test/api'), item('b', 'https://s.test/api')]));
    const data = (await res.json()) as { results: QualityProbeResult[] };
    expect(res.status).toBe(200);
    expect(state.calls).toBe(1);
    expect(data.results).toHaveLength(2);
    expect(data.results.map((r) => r.sourceKey).sort()).toEqual(['a', 'b']);
    expect(data.results.every((r) => r.height === 1080)).toBe(true);
  });

  it('探测完成后才写缓存；并发请求缓存未命中时也只会打一次源站', async () => {
    // 一次性发 6 条且同 key —— 没有合并逻辑的话，cache 还没写入就会 6 次都 miss
    const res = await POST(
      post(['1', '2', '3', '4', '5', '6'].map((k) => item(k, 'https://s.test/api')))
    );
    const data = (await res.json()) as { results: QualityProbeResult[] };
    expect(state.calls).toBe(1);
    expect(data.results).toHaveLength(6);
  });

  it('第二次同 key 请求命中缓存：不再调 probeQuality', async () => {
    await POST(post([item('a', 'https://s.test/api')]));
    expect(state.calls).toBe(1);
    await POST(post([item('a', 'https://s.test/api')]));
    expect(state.calls).toBe(1);
  });

  it('客户端断开等中断：error 为「探测已取消」且不写缓存（下次仍会重试）', async () => {
    state.abort = true;
    const res = await POST(post([item('a', 'https://s.test/api')]));
    const data = (await res.json()) as { results: QualityProbeResult[] };
    expect(data.results[0]).toMatchObject({ sourceKey: 'a', error: '探测已取消' });
    expect(state.cache.size).toBe(0);

    state.abort = false;
    await POST(post([item('a', 'https://s.test/api')]));
    expect(state.calls).toBe(2);
  });

  it('流式响应先写一行心跳，客户端据此区分「网关拦了」与「探测失败」', async () => {
    const res = await POST(
      new Request('https://local.test/api/quality?stream=1', {
        method: 'POST',
        body: JSON.stringify({ items: [item('a', 'https://s.test/api')] }),
      })
    );
    expect(res.headers.get('content-type')).toContain('application/x-ndjson');

    const lines = (await res.text())
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines[0]).toEqual({ ping: true });
    expect(lines[1]).toMatchObject({ sourceKey: 'a', height: 1080 });
  });

  describe('anericn：?refresh=1 强制重测', () => {
    const START = new Date('2026-01-01T00:00:00Z');
    const first = async (res: Response) => ((await res.json()) as { results: QualityProbeResult[] }).results[0];

    beforeEach(() => {
      // 只接管时钟：探测本身是真的 Promise，不能连定时器一起冻住
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(START);
    });

    it('缓存里有结论也重新探测，返回新结论', async () => {
      await POST(post([item('a', 'https://s.test/api')]));
      vi.setSystemTime(START.getTime() + 60_000);
      state.height = 720;

      const res = await POST(post([item('a', 'https://s.test/api')], '?refresh=1'));

      expect(state.calls).toBe(2);
      expect(await first(res)).toMatchObject({ sourceKey: 'a', height: 720 });
    });

    it('重测的新结论写回缓存：之后不带 refresh 的请求拿到的是新结论', async () => {
      await POST(post([item('a', 'https://s.test/api')]));
      vi.setSystemTime(START.getTime() + 60_000);
      state.height = 720;
      await POST(post([item('a', 'https://s.test/api')], '?refresh=1'));

      const res = await POST(post([item('a', 'https://s.test/api')]));

      expect(state.calls).toBe(2);
      expect(await first(res)).toMatchObject({ height: 720 });
    });

    it('刚测过的条目不重测：连点「重新测试」不会反复打源站', async () => {
      await POST(post([item('a', 'https://s.test/api')]));
      vi.setSystemTime(START.getTime() + 3_000);
      state.height = 720;

      const res = await POST(post([item('a', 'https://s.test/api')], '?refresh=1'));

      expect(state.calls).toBe(1);
      expect(await first(res)).toMatchObject({ height: 1080 });
    });

    it('一次重测里同 key 的多条仍然合并成一次探测', async () => {
      await POST(post([item('a', 'https://s.test/api')]));
      vi.setSystemTime(START.getTime() + 60_000);

      await POST(post([item('a', 'https://s.test/api'), item('b', 'https://s.test/api')], '?refresh=1'));

      expect(state.calls).toBe(2);
    });

    it('重测被中断：不覆盖原来缓存的结论', async () => {
      await POST(post([item('a', 'https://s.test/api')]));
      vi.setSystemTime(START.getTime() + 60_000);
      state.abort = true;
      await POST(post([item('a', 'https://s.test/api')], '?refresh=1'));
      state.abort = false;

      const res = await POST(post([item('a', 'https://s.test/api')]));

      expect(await first(res)).toMatchObject({ height: 1080 });
    });

    it('重测失败：这一次如实返回失败，但不拿它盖掉缓存里的好结论', async () => {
      await POST(post([item('a', 'https://s.test/api')]));
      vi.setSystemTime(START.getTime() + 60_000);
      state.error = '探测超时';

      const refreshed = await POST(post([item('a', 'https://s.test/api')], '?refresh=1'));

      expect(await first(refreshed)).toMatchObject({ sourceKey: 'a', error: '探测超时' });
      state.error = undefined;
      const res = await POST(post([item('a', 'https://s.test/api')]));
      expect(state.calls).toBe(2);
      expect(await first(res)).toMatchObject({ height: 1080 });
    });

    it('缓存里本来就是失败结论时，重测的结果照常写回', async () => {
      state.error = '探测超时';
      await POST(post([item('a', 'https://s.test/api')]));
      vi.setSystemTime(START.getTime() + 60_000);
      state.error = undefined;
      await POST(post([item('a', 'https://s.test/api')], '?refresh=1'));

      const res = await POST(post([item('a', 'https://s.test/api')]));

      expect(state.calls).toBe(2);
      expect(await first(res)).toMatchObject({ height: 1080 });
    });

    it('refresh 取其他值时不算强制重测', async () => {
      await POST(post([item('a', 'https://s.test/api')]));
      vi.setSystemTime(START.getTime() + 60_000);

      await POST(post([item('a', 'https://s.test/api')], '?refresh=true'));

      expect(state.calls).toBe(1);
    });
  });
});
