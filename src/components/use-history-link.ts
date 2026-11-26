'use client';

import { upsertHistory, type HistoryEntry } from '@/lib/db';
import { resolveSource, useAppStore } from '@/lib/store';
import { buildWatchUrl } from '@/lib/utils';

/** 播放进度在 10 秒到 95% 之间才算「看到一半」，开头和看完的不显示进度条 */
export function historyPercent(item: Pick<HistoryEntry, 'playbackPosition' | 'duration'>): number | null {
  const { playbackPosition: pos, duration } = item;
  if (!(pos > 10 && duration > 0 && pos < duration * 0.95)) return null;
  return Math.round((pos / duration) * 100);
}

export interface HistoryLink {
  href: string;
  /** 点击时刷新时间戳，让这部剧排到最前 */
  onClick: () => void;
}

/**
 * 观看历史条目的续播链接（观看历史抽屉与首页「继续观看」共用）。
 * 历史里只存定位信息，源地址按当前配置解析，源改名或换地址后仍能打开。
 */
export function useHistoryLink(item: HistoryEntry): HistoryLink {
  // 精确订阅：整份 useAppStore() 会让每条历史在任意 store 变化时重渲染
  const customAPIs = useAppStore((s) => s.customAPIs);
  const envSources = useAppStore((s) => s.envSources);
  const source = resolveSource({ customAPIs, envSources }, item.sourceKey);

  const href = buildWatchUrl({
    sourceKey: item.sourceKey,
    vodId: item.vodId,
    index: item.episodeIndex,
    title: item.title,
    sourceUrl: source?.url,
    detail: source?.detail,
  });

  return {
    href,
    onClick: () => {
      upsertHistory({ ...item, timestamp: Date.now() }).catch(() => {});
    },
  };
}
