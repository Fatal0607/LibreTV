/**
 * anericn：发现页的内容，直接从片源站取「最近更新」。
 *
 * - 同时用更新最勤的几个源，同名的片合成一条：某个源失效时页面照常有内容，也不用用户切源。
 * - 源连不上、或者很久没更新了，就换排在后面的源顶上。
 * - 分类用 browse-taxonomy 里统一的那一套，和取的是哪个源无关。
 *
 * 片源站只有按更新时间排的列表，没有热度，所以这里出来的都是「最近更新」。
 *
 * 翻页是尽力而为：第 N 页就是各个源、各个分类各自的第 N 页拼起来，页与页之间可能有重复（App 那边会去重），
 * 也不保证严格按时间排到底。
 */
import {
  BROWSE_CATEGORIES,
  classifySourceClasses,
  type BrowseCategoryId,
  type ClassifiedType,
  type SourceClass,
} from '@/lib/browse-taxonomy';
import { isAdultContent, normalizeTitle } from '@/lib/cms-parser';
import type { SourceConfig } from '@/lib/types';

export interface BrowseItem {
  title: string;
  pic?: string;
  /** 更新至第几集 / 清晰度之类的角标 */
  remarks?: string;
  year?: string;
  area?: string;
  category: BrowseCategoryId;
  sub?: string;
  /** 片源站上的更新时间（毫秒） */
  updatedAt: number;
}

export interface BrowseFeed {
  items: BrowseItem[];
  hasMore: boolean;
}

export interface BrowseRow {
  category: BrowseCategoryId;
  label: string;
  items: BrowseItem[];
}

/** 取数据用到的外部能力，测试里换成假的 */
export interface BrowseDeps {
  /** 请求片源站并解析成 JSON；失败就抛 */
  fetchJson: (url: string) => Promise<unknown>;
  now: () => number;
}

/** 一个源的分类表和新鲜程度 */
interface SourceCatalog {
  source: SourceConfig;
  types: ClassifiedType[];
  /** 这个源最新一条内容的更新时间；取不到时是 0 */
  newestAt: number;
}

interface TypePage {
  items: BrowseItem[];
  hasMore: boolean;
}

interface CacheEntry<T> {
  value: T;
  storedAt: number;
}

/** 分类页（选了小类）同时用几个源 */
const SOURCES_PER_SUB = 3;
/** 分类页选「全部」时同时用几个源：一个源要按小类逐个去取，源多了请求太多 */
const SOURCES_PER_CATEGORY = 2;
/** 首页每一排只用一个源（各排轮着用不同的源），取不到再换下一个 */
const SOURCES_PER_ROW = 1;
/** 首页每一排最多放几部 */
const ROW_SIZE = 18;
/** 最新内容比「最勤的那个源」落后这么久，就算很久没更新，排到后面去 */
const STALE_AFTER_MS = 14 * 24 * 60 * 60 * 1000;
/** 一个源的一个大类最多拿几个分类去取（正常的源也就十几个）；一页最多留几条。防着片源站返回离谱的数据 */
const MAX_TYPES_PER_FEED = 20;
const MAX_ITEMS_PER_PAGE = 100;
const MAX_CLASSES = 300;

/** 分类表很少变，但它同时带着这个源「最新更新到什么时候」，用来给源排先后：缓存 1 小时。取不到时只记 5 分钟，源恢复了能很快用回来 */
const CATALOG_TTL_MS = 60 * 60 * 1000;
const CATALOG_FAIL_TTL_MS = 5 * 60 * 1000;
/** 一页列表 10 分钟内不重复去取 */
const PAGE_TTL_MS = 10 * 60 * 1000;
const PAGE_FAIL_TTL_MS = 2 * 60 * 1000;
/** 拼好的结果 10 分钟内直接用；过了 10 分钟、6 小时以内的先把旧的给出去，同时在后台更新 */
const FEED_FRESH_MS = 10 * 60 * 1000;
const FEED_STALE_MS = 6 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 800;

const catalogCache = new Map<string, CacheEntry<SourceCatalog | null>>();
const pageCache = new Map<string, CacheEntry<TypePage | null>>();
const feedCache = new Map<string, CacheEntry<unknown>>();
const inflight = new Map<string, Promise<unknown>>();

function remember<T>(cache: Map<string, CacheEntry<T>>, key: string, value: T, now: number): void {
  // 条目太多时把最早放进去的清掉（Map 按放入顺序遍历）
  if (cache.size >= MAX_CACHE_ENTRIES) {
    for (const oldest of cache.keys()) {
      cache.delete(oldest);
      if (cache.size < MAX_CACHE_ENTRIES / 2) break;
    }
  }
  cache.delete(key);
  cache.set(key, { value, storedAt: now });
}

/** 同一件事同时只做一次，后来的人等同一个结果 */
function once<T>(key: string, work: () => Promise<T>): Promise<T> {
  const running = inflight.get(key) as Promise<T> | undefined;
  if (running) return running;
  const started = work().finally(() => inflight.delete(key));
  inflight.set(key, started);
  return started;
}

function baseUrl(source: SourceConfig): string {
  return source.url.replace(/\/+$/, '');
}

function text(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

/** 片源站的时间是「2026-12-01 11:34:03」这样的北京时间 */
function parseTime(value: unknown): number {
  const raw = text(value);
  if (!raw) return 0;
  const parsed = Date.parse(`${raw.replace(' ', 'T')}+08:00`);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** 年份：有的源没有年份时写的是 0 */
function yearOf(value: unknown): string | undefined {
  const year = text(value);
  return year && year !== '0' ? year : undefined;
}

function listOf(data: unknown, field: 'list' | 'class'): Record<string, unknown>[] {
  if (!data || typeof data !== 'object') return [];
  const value = (data as Record<string, unknown>)[field];
  return Array.isArray(value) ? value.filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === 'object') : [];
}

async function loadCatalog(source: SourceConfig, deps: BrowseDeps): Promise<SourceCatalog | null> {
  const key = baseUrl(source);
  const cached = catalogCache.get(key);
  if (cached) {
    const ttl = cached.value ? CATALOG_TTL_MS : CATALOG_FAIL_TTL_MS;
    if (deps.now() - cached.storedAt < ttl) return cached.value;
  }
  return once(`catalog:${key}`, async () => {
    let catalog: SourceCatalog | null = null;
    try {
      const data = await deps.fetchJson(`${key}?ac=list`);
      const classes: SourceClass[] = listOf(data, 'class').slice(0, MAX_CLASSES).map((entry) => ({
        id: text(entry.type_id) ?? '',
        name: text(entry.type_name) ?? '',
        parentId: text(entry.type_pid),
      }));
      const types = classifySourceClasses(classes);
      const now = deps.now();
      const newestAt = Math.max(0, ...listOf(data, 'list').slice(0, MAX_ITEMS_PER_PAGE).map((entry) => Math.min(parseTime(entry.vod_time), now)));
      // 一个分类都对不上的源在发现页用不了，当作取不到
      if (types.length > 0) catalog = { source, types, newestAt };
    } catch {
      catalog = null;
    }
    remember(catalogCache, key, catalog, deps.now());
    return catalog;
  });
}

/**
 * 给源排个先后，连不上的不要。分成两拨：最近还在更新的（越新越靠前）、很久没更新的。
 * 后一拨只在前一拨不够用的时候才用。
 */
function rankCatalogs(catalogs: readonly (SourceCatalog | null)[]): { fresh: SourceCatalog[]; stale: SourceCatalog[] } {
  const alive = catalogs
    .filter((catalog): catalog is SourceCatalog => catalog !== null)
    .sort((a, b) => b.newestAt - a.newestAt);
  const newest = alive[0]?.newestAt ?? 0;
  const isStale = (catalog: SourceCatalog) => newest - catalog.newestAt > STALE_AFTER_MS;
  return { fresh: alive.filter((catalog) => !isStale(catalog)), stale: alive.filter(isStale) };
}

async function loadTypePage(
  source: SourceConfig,
  type: ClassifiedType,
  page: number,
  deps: BrowseDeps
): Promise<TypePage | null> {
  const key = `${baseUrl(source)}\n${type.typeId}\n${page}`;
  const cached = pageCache.get(key);
  if (cached) {
    const ttl = cached.value ? PAGE_TTL_MS : PAGE_FAIL_TTL_MS;
    if (deps.now() - cached.storedAt < ttl) return cached.value;
  }
  return once(`page:${key}`, async () => {
    let result: TypePage | null = null;
    try {
      const data = await deps.fetchJson(`${baseUrl(source)}?ac=videolist&t=${encodeURIComponent(type.typeId)}&pg=${page}`);
      const now = deps.now();
      const items: BrowseItem[] = [];
      for (const vod of listOf(data, 'list').slice(0, MAX_ITEMS_PER_PAGE)) {
        const title = text(vod.vod_name);
        // 分类对上了，条目自己标的类型也可能是成人的：再筛一遍
        if (!title || isAdultContent(text(vod.type_name))) continue;
        items.push({
          title,
          pic: text(vod.vod_pic),
          remarks: text(vod.vod_remarks),
          year: yearOf(vod.vod_year),
          area: text(vod.vod_area),
          category: type.category,
          sub: type.sub,
          // 有的源会把时间写到未来去，那样它会一直排在最前面：最多算到现在
          updatedAt: Math.min(parseTime(vod.vod_time), now),
        });
      }
      const pageCount = Number.parseInt(String((data as { pagecount?: unknown })?.pagecount ?? '1'), 10);
      result = { items, hasMore: Number.isFinite(pageCount) && page < pageCount };
    } catch {
      result = null;
    }
    remember(pageCache, key, result, deps.now());
    return result;
  });
}

/** 一个源在这个分类（和小类）下的全部内容：把对得上的各个分类各取一页拼起来。全都取不到时返回 null */
async function loadFromSource(
  catalog: SourceCatalog,
  category: BrowseCategoryId,
  sub: string | undefined,
  page: number,
  deps: BrowseDeps
): Promise<TypePage | null> {
  const types = catalog.types
    .filter((type) => type.category === category && (!sub || type.sub === sub))
    .slice(0, MAX_TYPES_PER_FEED);
  if (types.length === 0) return null;
  const pages = await Promise.all(types.map((type) => loadTypePage(catalog.source, type, page, deps)));
  const loaded = pages.filter((entry): entry is TypePage => entry !== null);
  const items = loaded.flatMap((entry) => entry.items);
  // 连得上但一条都没有，和取不到一样对待：让别的源顶上
  if (items.length === 0) return null;
  return { items, hasMore: loaded.some((entry) => entry.hasMore) };
}

/** 同名的片合成一条（留更新时间最新的那条，缺封面时用别的源的），再按更新时间从新到旧排 */
export function mergeItems(items: readonly BrowseItem[]): BrowseItem[] {
  const byTitle = new Map<string, BrowseItem>();
  for (const item of items) {
    const key = normalizeTitle(item.title);
    if (!key) continue;
    const existing = byTitle.get(key);
    if (!existing) {
      byTitle.set(key, item);
      continue;
    }
    const [newer, older] = item.updatedAt > existing.updatedAt ? [item, existing] : [existing, item];
    byTitle.set(key, { ...newer, pic: newer.pic ?? older.pic, year: newer.year ?? older.year, area: newer.area ?? older.area });
  }
  return [...byTitle.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

interface FeedOptions {
  sources: readonly SourceConfig[];
  category: BrowseCategoryId;
  sub?: string;
  page: number;
  /** 同时用几个源 */
  width: number;
  /** 从排好的源里第几个开始用（首页各排错开，不都压在同一个源上） */
  offset?: number;
}

async function buildFeed(options: FeedOptions, deps: BrowseDeps): Promise<BrowseFeed> {
  const { sources, category, sub, page, width, offset = 0 } = options;
  const catalogs = await Promise.all(sources.map((source) => loadCatalog(source, deps)));
  const has = (catalog: SourceCatalog) =>
    catalog.types.some((type) => type.category === category && (!sub || type.sub === sub));
  const ranked = rankCatalogs(catalogs);
  const fresh = ranked.fresh.filter(has);
  const stale = ranked.stale.filter(has);
  if (fresh.length + stale.length === 0) return { items: [], hasMore: false };

  // 还在更新的源从 offset 开始转一圈，都试得到；很久没更新的始终排最后
  const start = fresh.length > 0 ? offset % fresh.length : 0;
  const queue = [...fresh.slice(start), ...fresh.slice(0, start), ...stale];
  const loaded: TypePage[] = [];
  // 先同时取前 width 个；有取不到的，再用后面的源一个个补，直到凑够或者没有源了
  let next = Math.min(width, queue.length);
  const first = await Promise.all(queue.slice(0, next).map((catalog) => loadFromSource(catalog, category, sub, page, deps)));
  loaded.push(...first.filter((entry): entry is TypePage => entry !== null));
  while (loaded.length < width && next < queue.length) {
    const result = await loadFromSource(queue[next], category, sub, page, deps);
    next += 1;
    if (result) loaded.push(result);
  }

  return {
    items: mergeItems(loaded.flatMap((entry) => entry.items)),
    hasMore: loaded.some((entry) => entry.hasMore),
  };
}

function sourcesKey(sources: readonly SourceConfig[]): string {
  return sources.map(baseUrl).sort().join('|');
}

/**
 * 先看缓存：新鲜的直接用；有点旧的先给出去、同时在后台更新；没有或者太旧才等着现取。
 * 现取的结果是空的（源全都连不上）时不记下来，下次再试。
 */
async function cached<T>(key: string, deps: BrowseDeps, isEmpty: (value: T) => boolean, build: () => Promise<T>): Promise<T> {
  const refresh = () =>
    once(`feed:${key}`, async () => {
      const value = await build();
      if (!isEmpty(value)) remember(feedCache, key, value, deps.now());
      return value;
    });
  const entry = feedCache.get(key) as CacheEntry<T> | undefined;
  if (!entry) return refresh();
  const age = deps.now() - entry.storedAt;
  if (age < FEED_FRESH_MS) return entry.value;
  if (age < FEED_STALE_MS) {
    // 后台更新失败不影响这一次：旧的照样给出去
    void refresh().catch(() => undefined);
    return entry.value;
  }
  const fresh = await refresh();
  // 现在一个源都连不上：宁可给旧的，也不给空的
  return isEmpty(fresh) ? entry.value : fresh;
}

/** 分类页：某个大类（可以再选小类）的一页最近更新 */
export function browseFeed(
  options: { sources: readonly SourceConfig[]; category: BrowseCategoryId; sub?: string; page: number },
  deps: BrowseDeps
): Promise<BrowseFeed> {
  const { sources, category, sub, page } = options;
  const key = `feed\n${sourcesKey(sources)}\n${category}\n${sub ?? ''}\n${page}`;
  const width = sub ? SOURCES_PER_SUB : SOURCES_PER_CATEGORY;
  return cached(key, deps, (feed: BrowseFeed) => feed.items.length === 0, () =>
    buildFeed({ sources, category, sub, page, width }, deps)
  );
}

/** 首页：每个大类一排最近更新。一部都取不到的大类不出现 */
export function browseHome(options: { sources: readonly SourceConfig[] }, deps: BrowseDeps): Promise<BrowseRow[]> {
  const { sources } = options;
  const key = `home\n${sourcesKey(sources)}`;
  return cached(key, deps, (rows: BrowseRow[]) => rows.length === 0, async () => {
    const rows = await Promise.all(
      BROWSE_CATEGORIES.map(async ({ id, label }, index) => {
        const feed = await buildFeed({ sources, category: id, page: 1, width: SOURCES_PER_ROW, offset: index }, deps);
        return { category: id, label, items: feed.items.slice(0, ROW_SIZE) };
      })
    );
    return rows.filter((row) => row.items.length > 0);
  });
}

/** 测试用：把缓存清干净 */
export function resetBrowseCacheForTest(): void {
  catalogCache.clear();
  pageCache.clear();
  feedCache.clear();
  inflight.clear();
}
