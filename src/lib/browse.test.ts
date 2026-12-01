/**
 * 发现页内容的取法：多个源合并、同名去重、源失效时换下一个、缓存。
 * 片源站一律用假的，不发真实请求。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { browseFeed, browseHome, mergeItems, resetBrowseCacheForTest, type BrowseDeps, type BrowseItem } from './browse';
import type { SourceConfig } from '@/lib/types';

const NOW = Date.parse('2026-12-01T12:00:00+08:00');

interface FakeVod {
  name: string;
  time: string;
  pic?: string;
  type?: string;
}

interface FakeSite {
  /** "编号:名字:父编号" */
  classes: string[];
  /** 最新一条的更新时间 */
  newest: string;
  /** 分类编号 → 这一类的内容；没写的分类是空的 */
  lists: Record<string, FakeVod[]>;
  /** 整个站连不上 */
  down?: boolean;
  /** 这些分类的列表取不到 */
  brokenTypes?: string[];
}

function source(key: string): SourceConfig {
  return { key, name: key, url: `https://${key}.test/api.php/provide/vod` };
}

function makeDeps(sites: Record<string, FakeSite>) {
  const state = { now: NOW, calls: [] as string[] };
  const deps: BrowseDeps = {
    now: () => state.now,
    fetchJson: async (url) => {
      state.calls.push(url);
      const parsed = new URL(url);
      const key = parsed.hostname.replace('.test', '');
      const site = sites[key];
      if (!site || site.down) throw new Error('连不上');
      if (parsed.searchParams.get('ac') === 'list') {
        return {
          class: site.classes.map((spec) => {
            const [id, name, parent] = spec.split(':');
            return { type_id: Number(id), type_name: name, type_pid: Number(parent ?? 0) };
          }),
          list: [{ vod_name: '最新的一条', vod_time: site.newest }],
        };
      }
      const typeId = parsed.searchParams.get('t') ?? '';
      if (site.brokenTypes?.includes(typeId)) throw new Error('HTTP 500');
      const list = site.lists[typeId] ?? [];
      return {
        pagecount: 3,
        list: list.map((vod) => ({
          vod_name: vod.name,
          vod_time: vod.time,
          vod_pic: vod.pic ?? '',
          type_name: vod.type ?? '国产剧',
          vod_remarks: '更新至10集',
          vod_year: '2026',
        })),
      };
    },
  };
  return { deps, state };
}

const TV_CLASSES = ['2:连续剧', '13:国产剧:2', '15:韩国剧:2', '1:电影', '6:动作片:1'];

function site(overrides: Partial<FakeSite> = {}): FakeSite {
  return { classes: TV_CLASSES, newest: '2026-12-01 11:00:00', lists: {}, ...overrides };
}

const titles = (items: BrowseItem[]) => items.map((item) => item.title);

beforeEach(() => resetBrowseCacheForTest());

describe('mergeItems', () => {
  const item = (title: string, updatedAt: number, pic?: string): BrowseItem => ({ title, updatedAt, pic, category: 'tv' });

  it('同名的片只留一条，留更新时间最新的；它没有封面时用另一条的', () => {
    const merged = mergeItems([item('繁花', 100, 'a.jpg'), item('繁 花', 300), item('漫长的季节', 200)]);
    expect(merged).toEqual([
      { title: '繁 花', updatedAt: 300, pic: 'a.jpg', category: 'tv', year: undefined, area: undefined },
      item('漫长的季节', 200),
    ]);
  });

  it('按更新时间从新到旧排', () => {
    expect(titles(mergeItems([item('甲', 1), item('乙', 3), item('丙', 2)]))).toEqual(['乙', '丙', '甲']);
  });
});

describe('browseFeed', () => {
  it('把几个源的同一个小类合起来，同名去重，按更新时间排', async () => {
    const { deps } = makeDeps({
      a: site({ lists: { '13': [{ name: '繁花', time: '2026-12-01 10:00:00' }, { name: '只有甲有', time: '2026-11-30 10:00:00' }] } }),
      b: site({ lists: { '13': [{ name: '繁花', time: '2026-12-01 11:00:00', pic: 'b.jpg' }, { name: '只有乙有', time: '2026-12-01 09:00:00' }] } }),
    });

    const feed = await browseFeed({ sources: [source('a'), source('b')], category: 'tv', sub: 'cn', page: 1 }, deps);

    expect(titles(feed.items)).toEqual(['繁花', '只有乙有', '只有甲有']);
    expect(feed.items[0]).toMatchObject({ pic: 'b.jpg', category: 'tv', sub: 'cn', remarks: '更新至10集', year: '2026' });
    expect(feed.hasMore).toBe(true);
  });

  it('选了小类就只取对得上的分类，不选就把这个大类下的小类都取一遍', async () => {
    const sites = { a: site({ lists: { '13': [{ name: '国产', time: '2026-12-01 10:00:00' }], '15': [{ name: '韩剧', time: '2026-12-01 09:00:00', type: '韩国剧' }] } }) };
    const one = makeDeps(sites);
    await browseFeed({ sources: [source('a')], category: 'tv', sub: 'cn', page: 2 }, one.deps);
    expect(one.state.calls.filter((url) => url.includes('ac=videolist'))).toEqual(['https://a.test/api.php/provide/vod?ac=videolist&t=13&pg=2']);

    resetBrowseCacheForTest();
    const all = makeDeps(sites);
    const feed = await browseFeed({ sources: [source('a')], category: 'tv', page: 1 }, all.deps);
    expect(titles(feed.items)).toEqual(['国产', '韩剧']);
    expect(all.state.calls.filter((url) => url.includes('ac=videolist')).sort()).toEqual([
      'https://a.test/api.php/provide/vod?ac=videolist&t=13&pg=1',
      'https://a.test/api.php/provide/vod?ac=videolist&t=15&pg=1',
    ]);
  });

  it('有的源连不上：用排在后面的源顶上', async () => {
    const { deps } = makeDeps({
      a: site({ down: true }),
      b: site({ brokenTypes: ['13'] }),
      c: site({ lists: { '13': [{ name: '丙的', time: '2026-12-01 08:00:00' }] } }),
      d: site({ lists: { '13': [{ name: '丁的', time: '2026-12-01 07:00:00' }] } }),
      e: site({ lists: { '13': [{ name: '戊的', time: '2026-12-01 06:00:00' }] } }),
    });

    const feed = await browseFeed(
      { sources: ['a', 'b', 'c', 'd', 'e'].map(source), category: 'tv', sub: 'cn', page: 1 },
      deps
    );

    expect(titles(feed.items)).toEqual(['丙的', '丁的', '戊的']);
  });

  it('源连得上但这一类是空的：也换下一个源', async () => {
    const { deps } = makeDeps({
      a: site({ newest: '2026-12-01 11:30:00', lists: { '6': [] } }),
      b: site({ newest: '2026-12-01 11:00:00', lists: { '6': [{ name: '乙的', time: '2026-12-01 08:00:00' }] } }),
    });

    // 首页的一排只用一个源：电影这一排先用排第一的甲，它是空的，要换成乙
    const rows = await browseHome({ sources: [source('a'), source('b')] }, deps);

    expect(rows.map((row) => titles(row.items))).toEqual([['乙的']]);
  });

  it('很久没更新的源排到最后：别的源够用时不去取它', async () => {
    const fresh = (name: string) => site({ lists: { '13': [{ name, time: '2026-12-01 08:00:00' }] } });
    const { deps, state } = makeDeps({
      old: site({ newest: '2026-09-06 11:45:44', lists: { '13': [{ name: '旧的', time: '2026-09-06 11:45:44' }] } }),
      a: fresh('甲'),
      b: fresh('乙'),
      c: fresh('丙'),
    });

    const feed = await browseFeed({ sources: ['old', 'a', 'b', 'c'].map(source), category: 'tv', sub: 'cn', page: 1 }, deps);

    expect(titles(feed.items).sort()).toEqual(['丙', '乙', '甲'].sort());
    expect(state.calls.some((url) => url.startsWith('https://old.test') && url.includes('ac=videolist'))).toBe(false);
  });

  it('只剩很久没更新的源时，还是用它', async () => {
    const { deps } = makeDeps({
      old: site({ newest: '2026-09-06 11:45:44', lists: { '13': [{ name: '旧的', time: '2026-09-06 11:45:44' }] } }),
      a: site({ down: true }),
    });

    const feed = await browseFeed({ sources: ['old', 'a'].map(source), category: 'tv', sub: 'cn', page: 1 }, deps);

    expect(titles(feed.items)).toEqual(['旧的']);
  });

  it('条目自己标着成人类型的不要', async () => {
    const { deps } = makeDeps({
      a: site({ lists: { '13': [{ name: '正常的', time: '2026-12-01 08:00:00' }, { name: '不该出现', time: '2026-12-01 09:00:00', type: '伦理片' }] } }),
    });

    const feed = await browseFeed({ sources: [source('a')], category: 'tv', sub: 'cn', page: 1 }, deps);

    expect(titles(feed.items)).toEqual(['正常的']);
  });

  it('片源站给的分类多得离谱时，一个大类最多只取其中一部分', async () => {
    const many = Array.from({ length: 60 }, (_, index) => `${100 + index}:类型${index}片:1`);
    const { deps, state } = makeDeps({ a: site({ classes: ['1:电影', ...many] }) });

    await browseFeed({ sources: [source('a')], category: 'movie', page: 1 }, deps);

    expect(state.calls.filter((url) => url.includes('ac=videolist')).length).toBe(20);
  });

  it('一页里条目多得离谱时只留前面一部分；更新时间在未来的按现在算', async () => {
    const lots = Array.from({ length: 300 }, (_, index) => ({ name: `片${index}`, time: '2026-12-01 08:00:00' }));
    const { deps } = makeDeps({ a: site({ lists: { '13': [{ name: '来自未来', time: '2030-01-01 00:00:00' }, ...lots] } }) });

    const feed = await browseFeed({ sources: [source('a')], category: 'tv', sub: 'cn', page: 1 }, deps);

    expect(feed.items).toHaveLength(100);
    expect(feed.items.find((entry) => entry.title === '来自未来')?.updatedAt).toBe(NOW);
  });

  it('后台更新失败时不冒出未处理的错误，下一次还是给旧的', async () => {
    const sites = { a: site({ lists: { '13': [{ name: '旧内容', time: '2026-12-01 08:00:00' }] } }) };
    const { deps, state } = makeDeps(sites);
    const request = { sources: [source('a')], category: 'tv' as const, sub: 'cn', page: 1 };
    await browseFeed(request, deps);

    sites.a.down = true;
    state.now += 11 * 60 * 1000;
    expect(titles((await browseFeed(request, deps)).items)).toEqual(['旧内容']);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(titles((await browseFeed(request, deps)).items)).toEqual(['旧内容']);
  });

  it('十分钟内再要同一页：不再去打源站', async () => {
    const { deps, state } = makeDeps({ a: site({ lists: { '13': [{ name: '甲', time: '2026-12-01 08:00:00' }] } }) });
    const request = { sources: [source('a')], category: 'tv' as const, sub: 'cn', page: 1 };
    await browseFeed(request, deps);
    const callsAfterFirst = state.calls.length;

    state.now += 9 * 60 * 1000;
    const again = await browseFeed(request, deps);

    expect(titles(again.items)).toEqual(['甲']);
    expect(state.calls.length).toBe(callsAfterFirst);
  });

  it('过了十分钟：先把旧的给出去，同时在后台更新，下一次拿到新的', async () => {
    const sites = { a: site({ lists: { '13': [{ name: '旧内容', time: '2026-12-01 08:00:00' }] } }) };
    const { deps, state } = makeDeps(sites);
    const request = { sources: [source('a')], category: 'tv' as const, sub: 'cn', page: 1 };
    await browseFeed(request, deps);

    sites.a.lists['13'] = [{ name: '新内容', time: '2026-12-01 12:30:00' }];
    state.now += 11 * 60 * 1000;
    const stale = await browseFeed(request, deps);
    expect(titles(stale.items)).toEqual(['旧内容']);

    // 等后台那次更新做完
    await new Promise((resolve) => setTimeout(resolve, 0));
    const fresh = await browseFeed(request, deps);
    expect(titles(fresh.items)).toEqual(['新内容']);
  });

  it('缓存太旧了、源又全都连不上：宁可给旧的，也不给空的', async () => {
    const sites = { a: site({ lists: { '13': [{ name: '旧内容', time: '2026-12-01 08:00:00' }] } }) };
    const { deps, state } = makeDeps(sites);
    const request = { sources: [source('a')], category: 'tv' as const, sub: 'cn', page: 1 };
    await browseFeed(request, deps);

    sites.a.down = true;
    state.now += 7 * 60 * 60 * 1000;
    const feed = await browseFeed(request, deps);

    expect(titles(feed.items)).toEqual(['旧内容']);
  });

  it('一个源都没有、或者都连不上：空的，不出错，也不把空结果记下来', async () => {
    const { deps } = makeDeps({ a: site({ down: true }) });
    expect(await browseFeed({ sources: [], category: 'tv', page: 1 }, deps)).toEqual({ items: [], hasMore: false });
    expect(await browseFeed({ sources: [source('a')], category: 'tv', page: 1 }, deps)).toEqual({ items: [], hasMore: false });

    // 源恢复之后（过了「连不上」的 5 分钟记忆）马上能取到
    const recovered = makeDeps({ a: site({ lists: { '13': [{ name: '回来了', time: '2026-12-01 08:00:00' }] } }) });
    recovered.state.now = NOW + 6 * 60 * 1000;
    const feed = await browseFeed({ sources: [source('a')], category: 'tv', page: 1 }, recovered.deps);
    expect(titles(feed.items)).toEqual(['回来了']);
  });

  it('同一页同时来了两个请求：源站只被打一遍', async () => {
    const { deps, state } = makeDeps({ a: site({ lists: { '13': [{ name: '甲', time: '2026-12-01 08:00:00' }] } }) });
    const request = { sources: [source('a')], category: 'tv' as const, sub: 'cn', page: 1 };

    await Promise.all([browseFeed(request, deps), browseFeed(request, deps)]);

    expect(state.calls.filter((url) => url.includes('ac=videolist'))).toHaveLength(1);
    expect(state.calls.filter((url) => url.includes('ac=list'))).toHaveLength(1);
  });
});

describe('browseHome', () => {
  it('每个大类一排；一部都没有的大类不出现；每排各自去重', async () => {
    const { deps } = makeDeps({
      a: site({
        lists: {
          '13': [{ name: '剧甲', time: '2026-12-01 10:00:00' }],
          '15': [{ name: '剧乙', time: '2026-12-01 11:00:00', type: '韩国剧' }],
          '6': [{ name: '片甲', time: '2026-12-01 09:00:00', type: '动作片' }],
        },
      }),
    });

    const rows = await browseHome({ sources: [source('a')] }, deps);

    expect(rows.map((row) => [row.category, row.label, titles(row.items)])).toEqual([
      ['movie', '电影', ['片甲']],
      ['tv', '剧集', ['剧乙', '剧甲']],
    ]);
  });

  it('各排轮着用不同的源，不都压在一个源上；那个源取不到再换别的', async () => {
    const { deps, state } = makeDeps({
      a: site({ newest: '2026-12-01 11:30:00', lists: { '6': [{ name: '甲的电影', time: '2026-12-01 09:00:00' }], '13': [{ name: '甲的剧', time: '2026-12-01 09:00:00' }] } }),
      b: site({ newest: '2026-12-01 11:00:00', lists: { '6': [{ name: '乙的电影', time: '2026-12-01 09:00:00' }], '13': [{ name: '乙的剧', time: '2026-12-01 09:00:00' }] } }),
    });

    const rows = await browseHome({ sources: [source('a'), source('b')] }, deps);

    // 电影是第 0 排，用排第一的甲；剧集是第 1 排，用乙
    expect(rows.map((row) => titles(row.items))).toEqual([['甲的电影'], ['乙的剧']]);
    expect(state.calls.filter((url) => url.includes('ac=videolist')).length).toBe(3);
  });

  it('轮着用源时只在还在更新的源里轮，很久没更新的始终排最后', async () => {
    const list = (name: string) => ({ '6': [{ name: `${name}的电影`, time: '2026-12-01 09:00:00' }], '13': [{ name: `${name}的剧`, time: '2026-12-01 09:00:00' }] });
    const { deps } = makeDeps({
      a: site({ newest: '2026-12-01 11:30:00', lists: list('甲') }),
      old: site({ newest: '2026-09-06 11:45:44', lists: list('旧') }),
    });

    const rows = await browseHome({ sources: [source('old'), source('a')] }, deps);

    // 剧集是第 1 排：只有一个还在更新的源，轮回来还是甲，轮不到旧的那个
    expect(rows.map((row) => titles(row.items))).toEqual([['甲的电影'], ['甲的剧']]);
  });

  it('一排最多 18 部', async () => {
    const many = Array.from({ length: 30 }, (_, index) => ({ name: `片${index}`, time: `2026-12-01 10:${String(index).padStart(2, '0')}:00` }));
    const { deps } = makeDeps({ a: site({ lists: { '6': many } }) });

    const rows = await browseHome({ sources: [source('a')] }, deps);

    expect(rows[0].items).toHaveLength(18);
    expect(rows[0].items[0].title).toBe('片29');
  });
});
