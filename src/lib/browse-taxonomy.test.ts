/**
 * 发现页的统一分类：各片源站自己的分类名、编号都不一样，这里把它们对到同一套分类上。
 * 用的是 2026-12-01 从五个共享源实际取回的分类表。
 */
import { describe, expect, it } from 'vitest';
import { BROWSE_CATEGORIES, classifySourceClasses, type SourceClass } from './browse-taxonomy';

/** "编号:名字" 或 "编号:名字:父编号"，用 | 隔开 */
function classes(spec: string): SourceClass[] {
  return spec.split('|').map((part) => {
    const [id, name, parentId] = part.trim().split(':');
    return { id, name, parentId };
  });
}

const MUJI = classes(
  '1:电影|2:电视剧|3:综艺|4:动漫|6:动作:1|23:悬疑:1|7:喜剧:1|8:爱情:1|9:科幻:1|10:恐怖:1|11:剧情:1|12:战争:1|20:灾难:1|39:动画:1|13:陆剧:2|14:美剧:2|15:韩剧:2|16:日剧:2|5:短剧:2|17:港剧:2|18:台剧:2|19:泰剧:2|25:国综:3|60:台综:3|26:韩综:3|27:港综:3|28:美综:3|55:日综:3|29:国创:4|30:日漫:4|61:儿童:4|31:韩漫:4|44:美漫:4|62:古装仙侠:5|63:年代穿越:5|64:脑洞悬疑:5|69:现代都市:5'
);
const FEIFAN = classes(
  '1:电影片|2:连续剧|3:综艺片|4:动漫片|6:动作片:1|7:喜剧片:1|8:爱情片:1|9:科幻片:1|10:恐怖片:1|11:剧情片:1|12:战争片:1|13:国产剧:2|14:香港剧:2|15:韩国剧:2|16:欧美剧:2|20:记录片:1|21:台湾剧:2|22:日本剧:2|23:海外剧:2|24:泰国剧:2|25:大陆综艺:3|26:港台综艺:3|27:日韩综艺:3|28:欧美综艺:3|29:国产动漫:4|30:日韩动漫:4|31:欧美动漫:4|32:港台动漫:4|33:海外动漫:4|34:伦理片:1|36:短剧:2'
);
const MODU = classes(
  '1:国产动漫|2:日韩动漫|3:欧美动漫|4:港台动漫|5:动漫电影|6:里番动漫|7:电影|8:连续剧|9:综艺|10:动作片:7|11:喜剧片:7|17:惊悚片:7|21:悬疑片:7|22:犯罪片:7|24:记录片:7|25:短片:7|26:国产剧:8|27:香港剧:8|28:韩国剧:8|29:欧美剧:8|33:泰国剧:8|34:大陆综艺:9|38:短剧:8|39:伦理片:7|40:体育|41:足球:40|42:AI漫剧'
);
const IKUN = classes(
  '1:电影|2:连续剧|3:综艺|4:动漫|5:伦理片|6:动作片:1|22:动画片:1|23:国产剧:2|31:大陆综艺:3|35:国产动漫:4|36:欧美动漫:4|37:日本动漫:4|40:体育|41:足球:40|43:内地明星|44:港台明星|45:爽文短剧:2|51:NBA:40|56:里番动漫:4'
);
const GUANGSU = classes(
  '1:电影|2:电视剧|3:综艺|4:动漫|6:动作片:1|13:大陆剧:2|15:港澳剧:2|16:韩剧:2|20:动漫电影:1|24:记录片|25:伦理片|30:体育赛事|31:短剧|32:预告片|33:足球:30|37:大陆综艺:3|41:中国动漫:4|42:日本动漫:4|44:古装仙侠:31|51:擦边短剧:31|52:AI漫剧:31'
);

/** 把分类结果整理成 "编号 → 大类/小类" 方便断言 */
function byId(source: SourceClass[]): Record<string, string> {
  return Object.fromEntries(
    classifySourceClasses(source).map((entry) => [entry.typeId, entry.sub ? `${entry.category}/${entry.sub}` : entry.category])
  );
}

describe('classifySourceClasses', () => {
  it('同一种分类在各个源里叫法不同，都对到同一个小类上', () => {
    expect(byId(MUJI)['13']).toBe('tv/cn'); // 陆剧
    expect(byId(FEIFAN)['13']).toBe('tv/cn'); // 国产剧
    expect(byId(GUANGSU)['13']).toBe('tv/cn'); // 大陆剧
    expect(byId(MUJI)['30']).toBe('anime/jpkr'); // 日漫
    expect(byId(FEIFAN)['30']).toBe('anime/jpkr'); // 日韩动漫
    expect(byId(IKUN)['37']).toBe('anime/jpkr'); // 日本动漫
    expect(byId(MUJI)['29']).toBe('anime/cn'); // 国创
    expect(byId(GUANGSU)['41']).toBe('anime/cn'); // 中国动漫
  });

  it('电影按类型分，剧集和综艺按地区分', () => {
    const feifan = byId(FEIFAN);
    expect(feifan['6']).toBe('movie/action');
    expect(feifan['10']).toBe('movie/horror');
    expect(feifan['14']).toBe('tv/hktw');
    expect(feifan['21']).toBe('tv/hktw');
    expect(feifan['15']).toBe('tv/jpkr');
    expect(feifan['16']).toBe('tv/west');
    expect(feifan['24']).toBe('tv/other');
    expect(feifan['25']).toBe('variety/cn');
    expect(feifan['27']).toBe('variety/jpkr');
    const muji = byId(MUJI);
    expect(muji['25']).toBe('variety/cn'); // 国综
    expect(muji['60']).toBe('variety/hktw'); // 台综
    expect(muji['23']).toBe('movie/mystery'); // 悬疑
    const modu = byId(MODU);
    expect(modu['17']).toBe('movie/horror'); // 惊悚片
    expect(modu['22']).toBe('movie/mystery'); // 犯罪片
  });

  it('大类本身不拿来取列表（多数源按大类筛不出东西），只用它下面的小类', () => {
    for (const source of [MUJI, FEIFAN, IKUN, GUANGSU]) {
      const result = byId(source);
      expect(result['1']).toBeUndefined();
      expect(result['2']).toBeUndefined();
      expect(result['3']).toBeUndefined();
      expect(result['4']).toBeUndefined();
    }
    expect(byId(MODU)['7']).toBeUndefined();
    expect(byId(MODU)['8']).toBeUndefined();
  });

  it('没有下级的顶层分类照常使用', () => {
    const modu = byId(MODU);
    expect(modu['1']).toBe('anime/cn');
    expect(modu['2']).toBe('anime/jpkr');
    expect(modu['4']).toBe('anime'); // 港台动漫：算动漫，但不在哪个小类里
    expect(byId(GUANGSU)['24']).toBe('doc');
  });

  it('纪录片、短剧、动画电影不跟着上级分类走', () => {
    expect(byId(FEIFAN)['20']).toBe('doc'); // 记录片挂在电影片下面
    expect(byId(MODU)['24']).toBe('doc');
    expect(byId(FEIFAN)['36']).toBe('short'); // 短剧挂在连续剧下面
    expect(byId(IKUN)['45']).toBe('short'); // 爽文短剧
    expect(byId(MUJI)['62']).toBe('short'); // 古装仙侠，上级是短剧
    expect(byId(GUANGSU)['44']).toBe('short');
    expect(byId(MUJI)['39']).toBe('movie/animation'); // 电影下面的「动画」
    expect(byId(IKUN)['22']).toBe('movie/animation'); // 动画片
    expect(byId(MODU)['5']).toBe('movie/animation'); // 动漫电影
    expect(byId(GUANGSU)['20']).toBe('movie/animation');
  });

  it('有下级的「短剧」本身不用，用它下面的小类', () => {
    expect(byId(MUJI)['5']).toBeUndefined();
    expect(byId(GUANGSU)['31']).toBeUndefined();
  });

  it('对不上小类的仍然算进大类', () => {
    expect(byId(MUJI)['20']).toBe('movie'); // 灾难
    expect(byId(MUJI)['61']).toBe('anime'); // 儿童
    expect(byId(MODU)['25']).toBe('movie'); // 短片
  });

  it('成人内容一律不要', () => {
    expect(byId(FEIFAN)['34']).toBeUndefined(); // 伦理片
    expect(byId(MODU)['39']).toBeUndefined();
    expect(byId(MODU)['6']).toBeUndefined(); // 里番动漫
    expect(byId(IKUN)['5']).toBeUndefined();
    expect(byId(IKUN)['56']).toBeUndefined();
    expect(byId(GUANGSU)['25']).toBeUndefined();
    expect(byId(GUANGSU)['51']).toBeUndefined(); // 擦边短剧
  });

  it('体育、明星、预告片、AI 漫剧这些不进发现页', () => {
    expect(byId(MODU)['40']).toBeUndefined();
    expect(byId(MODU)['41']).toBeUndefined();
    expect(byId(MODU)['42']).toBeUndefined();
    expect(byId(IKUN)['43']).toBeUndefined();
    expect(byId(IKUN)['51']).toBeUndefined();
    expect(byId(GUANGSU)['30']).toBeUndefined();
    expect(byId(GUANGSU)['32']).toBeUndefined();
    expect(byId(GUANGSU)['33']).toBeUndefined();
    expect(byId(GUANGSU)['52']).toBeUndefined();
  });

  it('分出来的大类、小类都在统一分类表里', () => {
    const known = new Set(BROWSE_CATEGORIES.flatMap((category) => [category.id, ...category.subs.map((sub) => `${category.id}/${sub.id}`)]));
    for (const source of [MUJI, FEIFAN, MODU, IKUN, GUANGSU]) {
      for (const value of Object.values(byId(source))) expect(known.has(value)).toBe(true);
    }
  });

  it('电影下面名字以「剧」结尾的（喜剧）是电影，不是剧集', () => {
    expect(byId(MUJI)['7']).toBe('movie/comedy');
    expect(byId(MUJI)['11']).toBe('movie/drama');
  });

  it('没有下级的顶层大类（只分了电影、电视剧的源）照常使用', () => {
    const flat = byId(classes('1:电影|2:电视剧|3:综艺|4:动漫|5:连续剧'));
    expect(flat).toEqual({ '1': 'movie', '2': 'tv', '3': 'variety', '4': 'anime', '5': 'tv' });
  });

  it('把两个地区合在一起叫的剧集分类也对得上小类', () => {
    const merged = byId(classes('2:连续剧|21:日韩剧:2|22:港台剧:2|23:欧美剧:2'));
    expect(merged).toEqual({ '21': 'tv/jpkr', '22': 'tv/hktw', '23': 'tv/west' });
  });

  it('漫剧不进发现页；名字里带小写 ai 的正常分类不受影响', () => {
    const result = byId(classes('2:连续剧|30:漫剧:2|31:Thai剧:2'));
    expect(result['30']).toBeUndefined();
    expect(result['31']).toBe('tv');
  });

  it('分类表是空的或者缺字段时不出错', () => {
    expect(classifySourceClasses([])).toEqual([]);
    expect(classifySourceClasses([{ id: '', name: '电影' }, { id: '9', name: '' }])).toEqual([]);
  });
});
