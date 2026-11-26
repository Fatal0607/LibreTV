'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, type HistoryEntry } from '@/lib/db';
import { useAppStore } from '@/lib/store';
import { cn, formatRelativeTime, formatTime } from '@/lib/utils';
import { Icon } from './icon';
import { SmartImage } from './smart-image';
import { openHistoryPanel } from './history-panel';
import { historyPercent, useHistoryLink } from './use-history-link';

/** 首页最多露出的条数，更早的从「全部」进观看历史抽屉 */
const RAIL_LIMIT = 12;

/**
 * anericn：首页「继续观看」。读本机 IndexedDB 里的观看历史，
 * 点一下直接回到上次的集数和位置（续播位置由播放页按进度表恢复）。
 * 没有记录时整段不渲染，不占首页位置。
 */
export function ContinueWatching() {
  const items = useLiveQuery(() => db.history.orderBy('timestamp').reverse().limit(RAIL_LIMIT).toArray(), []);
  if (!items || items.length === 0) return null;

  return (
    <section aria-labelledby="continue-watching-title" className="mb-8">
      <div className="flex items-center justify-between mb-3">
        <h2 id="continue-watching-title" className="flex items-center gap-1.5 text-sm font-medium text-content">
          <Icon name="clock" className="w-4 h-4 text-accent" />
          继续观看
        </h2>
        <button
          type="button"
          className="px-2 py-1 -mr-2 rounded-md text-xs text-muted hover:text-content hover:bg-hover transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          onClick={openHistoryPanel}
        >
          全部记录
        </button>
      </div>
      {/* 横向滑动：手机上一屏露出 2 张半，提示还能往右滑 */}
      <ul className="flex gap-3 overflow-x-auto snap-x snap-mandatory scrollbar-thin -mx-4 px-4 pb-2">
        {items.map((item) => (
          <ContinueCard key={item.id} item={item} />
        ))}
      </ul>
    </section>
  );
}

function ContinueCard({ item }: { item: HistoryEntry }) {
  const imageProxyMode = useAppStore((s) => s.imageProxyMode);
  const customImageProxy = useAppStore((s) => s.customImageProxy);
  const [imgFailed, setImgFailed] = useState(false);
  const link = useHistoryLink(item);
  const percent = historyPercent(item);
  const episode = item.totalEpisodes > 1 ? `第 ${item.episodeIndex + 1} 集` : null;

  return (
    <li className="snap-start shrink-0 w-[7.25rem] sm:w-36">
      <Link
        href={link.href}
        onClick={link.onClick}
        className="group block rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
        title={item.title}
      >
        <div className="relative aspect-[2/3] overflow-hidden rounded-lg bg-chip shadow-sm transition-[transform,box-shadow] duration-200 group-hover:-translate-y-0.5 group-hover:shadow-md">
          {item.pic && !imgFailed ? (
            <SmartImage
              url={item.pic}
              mode={imageProxyMode}
              customProxy={customImageProxy}
              alt=""
              className="w-full h-full object-cover"
              onExhausted={() => setImgFailed(true)}
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center px-2 text-center text-xs text-faint">
              {item.title}
            </div>
          )}
          {/* 底部渐变压住海报，集数和进度条在任何海报上都看得清 */}
          <div className="absolute inset-x-0 bottom-0 h-1/3 bg-gradient-to-t from-black/75 to-transparent pointer-events-none" />
          {episode && (
            <span className="absolute left-1.5 bottom-2.5 text-[11px] font-medium text-white drop-shadow">
              {episode}
            </span>
          )}
          <span className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-black/60 text-white">
              <svg className="w-4 h-4 translate-x-px" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                <path d="M8 5v14l11-7z" />
              </svg>
            </span>
          </span>
          <div className="absolute inset-x-0 bottom-0 h-1 bg-white/20">
            <div
              className={cn('h-full bg-accent', percent === null && 'opacity-0')}
              style={{ width: `${percent ?? 0}%` }}
            />
          </div>
        </div>
        <div className="mt-1.5 px-0.5">
          <div className="text-xs font-medium text-content truncate">{item.title}</div>
          <div className="text-[11px] text-faint truncate mt-0.5">
            {percent !== null ? `看到 ${formatTime(item.playbackPosition)}` : formatRelativeTime(item.timestamp)}
          </div>
        </div>
      </Link>
    </li>
  );
}
