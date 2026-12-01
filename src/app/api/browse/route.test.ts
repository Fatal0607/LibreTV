/**
 * anericn：发现页内容接口的单测：鉴权、参数校验、源地址校验、首页和分类页各自返回什么。
 * 取数据的部分（@/lib/browse）有自己的单测，这里换成假的。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';
import type { BrowseFeed, BrowseRow } from '@/lib/browse';

const state = vi.hoisted(() => ({
  loggedIn: true,
  blockedUrls: [] as string[],
  feedCalls: [] as unknown[],
  homeCalls: [] as unknown[],
  feed: { items: [], hasMore: false } as BrowseFeed,
  rows: [] as BrowseRow[],
  /** 取数据一直不回来 */
  hang: false,
}));

vi.mock('@/lib/api-guard', async () => {
  const { NextResponse } = await import('next/server');
  return {
    guardRequest: () => (state.loggedIn ? null : NextResponse.json({ error: '未登录' }, { status: 401 })),
    jsonError: (message: string, status: number) => NextResponse.json({ error: message }, { status }),
  };
});

vi.mock('@/lib/ssrf', () => ({
  checkUpstreamAllowed: async (url: string) =>
    state.blockedUrls.includes(url) ? { ok: false, reason: '目标地址解析到私有/保留网络' } : { ok: true },
}));

vi.mock('@/lib/browse', () => ({
  browseFeed: (options: unknown) => {
    state.feedCalls.push(options);
    return state.hang ? new Promise(() => {}) : Promise.resolve(state.feed);
  },
  browseHome: (options: unknown) => {
    state.homeCalls.push(options);
    return state.hang ? new Promise(() => {}) : Promise.resolve(state.rows);
  },
}));

const SOURCE = { key: 'a', name: '甲', url: 'https://a.example/api.php/provide/vod' };

function post(body: unknown): Request {
  return new Request('https://local.test/api/browse', {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  state.loggedIn = true;
  state.blockedUrls = [];
  state.feedCalls = [];
  state.homeCalls = [];
  state.feed = { items: [], hasMore: false };
  state.rows = [];
  state.hang = false;
  vi.useRealTimers();
});

describe('POST /api/browse', () => {
  it('没登录：401，不去取数据', async () => {
    state.loggedIn = false;
    const res = await POST(post({ sources: [SOURCE] }));
    expect(res.status).toBe(401);
    expect(state.homeCalls).toHaveLength(0);
  });

  it('不带分类：返回首页的各排内容，外加统一的分类表', async () => {
    state.rows = [{ category: 'movie', label: '电影', items: [{ title: '片甲', category: 'movie', updatedAt: 1 }] }];

    const res = await POST(post({ sources: [SOURCE] }));
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.rows).toEqual(state.rows);
    expect(data.categories.map((category: { id: string }) => category.id)).toEqual(['movie', 'tv', 'variety', 'anime', 'short', 'doc']);
    expect(data.categories[1].subs[0]).toEqual({ id: 'cn', label: '国产' });
    expect(state.homeCalls).toEqual([{ sources: [SOURCE] }]);
  });

  it('带分类：返回那一页的内容', async () => {
    state.feed = { items: [{ title: '剧甲', category: 'tv', sub: 'cn', updatedAt: 2 }], hasMore: true };

    const res = await POST(post({ sources: [SOURCE], category: 'tv', sub: 'cn', page: 3 }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(state.feed);
    expect(state.feedCalls).toEqual([{ sources: [SOURCE], category: 'tv', sub: 'cn', page: 3 }]);
  });

  it('不写页码就是第一页；不选小类就不带小类', async () => {
    await POST(post({ sources: [SOURCE], category: 'movie' }));
    expect(state.feedCalls).toEqual([{ sources: [SOURCE], category: 'movie', sub: undefined, page: 1 }]);
  });

  it('只把源的 key、名字、地址传下去，别的字段不要', async () => {
    await POST(post({ sources: [{ ...SOURCE, detail: 'https://x.example', isAdult: true, extra: 1 }] }));
    expect(state.homeCalls).toEqual([{ sources: [SOURCE] }]);
  });

  it.each([
    ['请求体不是 JSON', '{oops'],
    ['没有源', { sources: [] }],
    ['源不是数组', { sources: 'a' }],
    ['没有这个分类', { sources: [SOURCE], category: 'adult' }],
    ['这个分类下没有这个小类', { sources: [SOURCE], category: 'tv', sub: 'action' }],
    ['没有小类的分类带了小类', { sources: [SOURCE], category: 'doc', sub: 'cn' }],
    ['页码不是正整数', { sources: [SOURCE], category: 'tv', page: 0 }],
    ['页码太大', { sources: [SOURCE], category: 'tv', page: 51 }],
    ['页码不是数字', { sources: [SOURCE], category: 'tv', page: 'x' }],
  ])('%s：400', async (_name, body) => {
    const res = await POST(post(body));
    expect(res.status).toBe(400);
    expect(state.feedCalls).toHaveLength(0);
    expect(state.homeCalls).toHaveLength(0);
  });

  it('源太多：400', async () => {
    const sources = Array.from({ length: 41 }, (_, index) => ({ ...SOURCE, key: `s${index}`, url: `https://s${index}.example/api` }));
    expect((await POST(post({ sources }))).status).toBe(400);
  });

  it('地址不是 http(s) 的、解析到内网的源被去掉，剩下的照常用', async () => {
    const inner = { key: 'inner', name: '内网', url: 'https://inner.example/api' };
    state.blockedUrls = [inner.url];

    const res = await POST(post({ sources: [SOURCE, inner, { key: 'ftp', name: 'x', url: 'ftp://a.example/x' }, { key: 'none', name: 'y' }] }));

    expect(res.status).toBe(200);
    expect(state.homeCalls).toEqual([{ sources: [SOURCE] }]);
  });

  it('源地址里的查询参数和 # 后面的部分被去掉：同一个源不管怎么写，用的都是同一份缓存', async () => {
    await POST(post({ sources: [{ ...SOURCE, url: `${SOURCE.url}/?x=1#frag` }, { ...SOURCE, key: 'b', url: 'HTTPS://A.EXAMPLE/api.php/provide/vod' }] }));
    expect(state.homeCalls).toEqual([{ sources: [SOURCE] }]);
  });

  it('地址长得离谱的源不要', async () => {
    const long = { key: 'long', name: '长', url: `https://a.example/${'x'.repeat(3000)}` };
    await POST(post({ sources: [SOURCE, long] }));
    expect(state.homeCalls).toEqual([{ sources: [SOURCE] }]);
  });

  it('一个能用的源都没有：400', async () => {
    state.blockedUrls = [SOURCE.url];
    expect((await POST(post({ sources: [SOURCE] }))).status).toBe(400);
  });

  it('片源站迟迟不回来：到时间就返回 504，不让 App 一直等', async () => {
    vi.useFakeTimers();
    state.hang = true;

    const pending = POST(post({ sources: [SOURCE], category: 'tv' }));
    await vi.advanceTimersByTimeAsync(20_000);
    const res = await pending;

    expect(res.status).toBe(504);
  });
});
