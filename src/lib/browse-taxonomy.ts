/**
 * anericn：发现页用的统一分类。
 *
 * 各片源站自己的分类名和编号都不一样（国产剧 / 陆剧 / 大陆剧，日韩动漫 / 日本动漫 / 日漫），
 * 这里按名字把它们对到同一套「大类 + 小类」上，换哪个源取内容，页面上的分类都不变。
 *
 * 只用最底下一级的分类去取列表：实测五个源里有四个按大类（电影、连续剧）筛不出任何东西，按小类都正常。
 */
import { isAdultContent } from '@/lib/cms-parser';

export type BrowseCategoryId = 'movie' | 'tv' | 'variety' | 'anime' | 'short' | 'doc';

export interface BrowseSub {
  id: string;
  label: string;
}

export interface BrowseCategory {
  id: BrowseCategoryId;
  label: string;
  /** 二级筛选；没有的大类（短剧、纪录片）是空的 */
  subs: readonly BrowseSub[];
}

/** 片源站自己的一个分类 */
export interface SourceClass {
  id: string;
  name: string;
  /** 上级分类的编号；顶层的没有，或者是 0 */
  parentId?: string;
}

/** 片源站的一个分类对到统一分类上的结果 */
export interface ClassifiedType {
  typeId: string;
  category: BrowseCategoryId;
  /** 对得上小类时才有 */
  sub?: string;
}

interface SubRule extends BrowseSub {
  /** 分类名里有这些字就算这个小类 */
  pattern: RegExp;
}

const SUB_RULES: Readonly<Record<BrowseCategoryId, readonly SubRule[]>> = {
  movie: [
    { id: 'action', label: '动作', pattern: /动作/ },
    { id: 'comedy', label: '喜剧', pattern: /喜剧/ },
    { id: 'romance', label: '爱情', pattern: /爱情/ },
    { id: 'scifi', label: '科幻', pattern: /科幻/ },
    { id: 'horror', label: '恐怖', pattern: /恐怖|惊悚/ },
    { id: 'drama', label: '剧情', pattern: /剧情/ },
    { id: 'war', label: '战争', pattern: /战争/ },
    { id: 'mystery', label: '悬疑', pattern: /悬疑|犯罪/ },
    { id: 'animation', label: '动画', pattern: /动画|动漫电影/ },
  ],
  tv: [
    { id: 'cn', label: '国产', pattern: /国产|陆剧|大陆/ },
    { id: 'hktw', label: '港台', pattern: /香港|港剧|港澳|台湾|台剧/ },
    { id: 'jpkr', label: '日韩', pattern: /日本|日剧|韩国|韩剧/ },
    { id: 'west', label: '欧美', pattern: /欧美|美剧/ },
    { id: 'other', label: '海外', pattern: /海外|泰国|泰剧/ },
  ],
  variety: [
    { id: 'cn', label: '大陆', pattern: /大陆|国综|国产/ },
    { id: 'hktw', label: '港台', pattern: /港台|港综|台综/ },
    { id: 'jpkr', label: '日韩', pattern: /日韩|韩综|日综/ },
    { id: 'west', label: '欧美', pattern: /欧美|美综/ },
  ],
  anime: [
    { id: 'cn', label: '国产', pattern: /国产|国创|中国/ },
    { id: 'jpkr', label: '日韩', pattern: /日韩|日本|日漫|韩漫/ },
    { id: 'west', label: '欧美', pattern: /欧美|美漫/ },
  ],
  short: [],
  doc: [],
};

const CATEGORY_LABELS: Readonly<Record<BrowseCategoryId, string>> = {
  movie: '电影',
  tv: '剧集',
  variety: '综艺',
  anime: '动漫',
  short: '短剧',
  doc: '纪录片',
};

/** 发现页上的分类，按显示顺序 */
export const BROWSE_CATEGORIES: readonly BrowseCategory[] = (
  ['movie', 'tv', 'variety', 'anime', 'short', 'doc'] as const
).map((id) => ({
  id,
  label: CATEGORY_LABELS[id],
  subs: SUB_RULES[id].map(({ id: subId, label }) => ({ id: subId, label })),
}));

/** 不进发现页的分类：比赛录像、明星、预告片、AI 生成的漫剧。不忽略大小写：免得把名字里带小写 ai 的正常分类也排掉 */
const EXCLUDED = /体育|赛事|足球|篮球|台球|德甲|意甲|英超|西甲|法甲|NBA|CBA|LPL|明星|预告|漫剧|AI/;

const DOC = /[记纪]录片/;
const SHORT = /短剧/;
/** 算电影的动画：名字就叫动画片 / 动漫电影，或者挂在电影下面的「动画」 */
const MOVIE_ANIMATION = /动画片|动漫电影/;
const ANIME = /动漫|国创|日漫|韩漫|美漫/;
const VARIETY = /综艺|[国台韩港美日]综/;
const TV_PARENT = /连续剧|电视剧/;
const TV_NAME = /剧$/;
const MOVIE_PARENT = /^电影/;
const MOVIE_NAME = /片$/;

function isTopLevel(parentId: string | undefined): boolean {
  return !parentId || parentId === '0';
}

/** 这个分类属于哪个大类；ancestors 是它各级上级的名字 */
function categoryOf(name: string, ancestors: readonly string[]): BrowseCategoryId | null {
  const inAncestors = (pattern: RegExp) => ancestors.some((ancestor) => pattern.test(ancestor));
  if (DOC.test(name)) return 'doc';
  if (SHORT.test(name) || inAncestors(SHORT)) return 'short';
  if (MOVIE_ANIMATION.test(name) || (name === '动画' && inAncestors(MOVIE_PARENT))) return 'movie';
  if (ANIME.test(name) || inAncestors(/^动漫/)) return 'anime';
  if (VARIETY.test(name) || inAncestors(/^综艺/)) return 'variety';
  // 上级是电影的先定下来：电影下面的「喜剧」名字也以「剧」结尾，不能当成剧集
  if (inAncestors(MOVIE_PARENT)) return 'movie';
  if (inAncestors(TV_PARENT) || TV_PARENT.test(name) || TV_NAME.test(name)) return 'tv';
  if (MOVIE_PARENT.test(name) || MOVIE_NAME.test(name)) return 'movie';
  return null;
}

/**
 * 把一个片源站的分类表对到统一分类上。对不上的、成人的、不进发现页的都不在结果里。
 */
export function classifySourceClasses(classes: readonly SourceClass[]): ClassifiedType[] {
  const valid = classes.filter((entry) => entry.id && entry.name);
  const byId = new Map(valid.map((entry) => [entry.id, entry]));
  const parentIds = new Set(valid.filter((entry) => !isTopLevel(entry.parentId)).map((entry) => entry.parentId));

  const ancestorsOf = (entry: SourceClass): string[] => {
    const names: string[] = [];
    const seen = new Set<string>([entry.id]);
    let parentId = entry.parentId;
    // 防着分类表里有循环：每个编号只走一次
    while (!isTopLevel(parentId) && parentId && !seen.has(parentId)) {
      seen.add(parentId);
      const parent = byId.get(parentId);
      if (!parent) break;
      names.push(parent.name);
      parentId = parent.parentId;
    }
    return names;
  };

  const result: ClassifiedType[] = [];
  for (const entry of valid) {
    // 有下级的分类不拿来取列表，用它的下级
    if (parentIds.has(entry.id)) continue;
    const ancestors = ancestorsOf(entry);
    const names = [entry.name, ...ancestors];
    if (names.some((name) => isAdultContent(name) || EXCLUDED.test(name))) continue;
    const category = categoryOf(entry.name, ancestors);
    if (!category) continue;
    const sub = SUB_RULES[category].find((rule) => rule.pattern.test(entry.name));
    result.push(sub ? { typeId: entry.id, category, sub: sub.id } : { typeId: entry.id, category });
  }
  return result;
}
