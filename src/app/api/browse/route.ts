/**
 * anericn：发现页的内容，来自片源站的「最近更新」。
 *
 * POST /api/browse
 *   请求体 { sources, category?, sub?, page? }
 *   - 不带 category：首页，每个大类一排，外加统一的分类表 → { categories, rows }
 *   - 带 category（可以再带 sub、page）：那一页的内容 → { items, hasMore }
 *
 * 源由客户端带上来（它本机可能停用了某些源），和 /api/search 一样；地址先过出网校验。
 */
import { NextResponse } from 'next/server';
import { guardRequest, jsonError } from '@/lib/api-guard';
import { browseFeed, browseHome, type BrowseDeps } from '@/lib/browse';
import { BROWSE_CATEGORIES } from '@/lib/browse-taxonomy';
import { cmsRequestHeaders } from '@/lib/cms-parser';
import { fetchUpstream } from '@/lib/fetch-utils';
import { withHostLimit } from '@/lib/host-gate';
import { checkUpstreamAllowed } from '@/lib/ssrf';
import type { SourceConfig } from '@/lib/types';

export const runtime = 'nodejs';

/** 一次最多带多少个源 */
const MAX_SOURCES = 40;
const MAX_PAGE = 50;
/** 片源地址最长多少个字符 */
const MAX_URL_LENGTH = 2000;
/** 片源站一次返回的内容最多读这么多字符（正常的一页在 500KB 以内） */
const MAX_UPSTREAM_CHARS = 3_000_000;
/** 向片源站要一页数据最多等多久 */
const UPSTREAM_TIMEOUT_MS = 8000;
/** 整个请求最多等多久。到点先返回，已经发出去的请求照常做完、记进缓存，App 重试时就有了 */
const REQUEST_DEADLINE_MS = 20_000;

const deps: BrowseDeps = {
  now: () => Date.now(),
  // 同一个站同时只打几个请求：一个大类要按小类逐个取，不限的话会一下打过去十几个
  fetchJson: (url) =>
    withHostLimit(url, async () => {
      const res = await fetchUpstream(url, { timeoutMs: UPSTREAM_TIMEOUT_MS, headers: cmsRequestHeaders() });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.text();
      if (body.length > MAX_UPSTREAM_CHARS) throw new Error('片源返回的内容太大');
      return JSON.parse(body) as unknown;
    }),
};

/**
 * 片源地址统一成「协议 + 主机 + 路径」：查询参数和 # 后面的都不要，末尾的斜杠去掉。
 * 缓存是按地址记的，不这样做的话同一个源换个写法（加个 ?x=1）就能绕开缓存，一遍遍去打源站。
 */
function normalizeSourceUrl(url: string): string | null {
  if (url.length > MAX_URL_LENGTH) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

/** 从请求体里挑出能用的源：只留 key、名字、地址，地址统一写法、去掉重复的，再过出网校验 */
async function usableSources(raw: unknown[]): Promise<SourceConfig[]> {
  const seen = new Set<string>();
  const candidates = raw.flatMap((entry): SourceConfig[] => {
    if (!entry || typeof entry !== 'object') return [];
    const { key, name, url } = entry as Record<string, unknown>;
    if (typeof key !== 'string' || typeof url !== 'string') return [];
    const normalized = normalizeSourceUrl(url);
    if (!normalized || seen.has(normalized)) return [];
    seen.add(normalized);
    return [{ key, name: typeof name === 'string' ? name : key, url: normalized }];
  });
  const verdicts = await Promise.all(candidates.map((source) => checkUpstreamAllowed(source.url)));
  return candidates.filter((_, index) => verdicts[index].ok);
}

function deadline<T>(work: Promise<T>): Promise<T | 'timeout'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), REQUEST_DEADLINE_MS);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

export async function POST(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await req.json();
    if (!parsed || typeof parsed !== 'object') return jsonError('请求格式不对', 400);
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonError('请求格式不对', 400);
  }

  if (!Array.isArray(body.sources) || body.sources.length === 0) return jsonError('没有可用的片源', 400);
  if (body.sources.length > MAX_SOURCES) return jsonError(`片源太多（最多 ${MAX_SOURCES} 个）`, 400);

  const category = BROWSE_CATEGORIES.find((entry) => entry.id === body.category);
  if (body.category !== undefined && !category) return jsonError('没有这个分类', 400);
  if (body.sub !== undefined && !category?.subs.some((sub) => sub.id === body.sub)) return jsonError('没有这个小类', 400);
  const page = body.page === undefined ? 1 : body.page;
  if (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > MAX_PAGE) return jsonError('页码不对', 400);

  const sources = await usableSources(body.sources);
  if (sources.length === 0) return jsonError('没有可用的片源', 400);

  if (!category) {
    const rows = await deadline(browseHome({ sources }, deps));
    if (rows === 'timeout') return jsonError('片源响应太慢，请稍后再试', 504);
    return NextResponse.json({ categories: BROWSE_CATEGORIES, rows });
  }

  const feed = await deadline(browseFeed({ sources, category: category.id, sub: body.sub as string | undefined, page }, deps));
  if (feed === 'timeout') return jsonError('片源响应太慢，请稍后再试', 504);
  return NextResponse.json(feed);
}
