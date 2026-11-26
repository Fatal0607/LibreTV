'use client';

import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import Link from 'next/link';
import { Drawer } from './drawer';
import { ConfirmDialog } from './confirm-dialog';
import { EmptyState, LoadingState } from './states';
import { Icon } from './icon';
import { SmartImage } from './smart-image';
import {
  db,
  clearAllHistory,
  importHistoryBackup,
  readHistoryForBackup,
  removeHistory,
  upsertHistory,
  MAX_HISTORY,
  type HistoryEntry,
} from '@/lib/db';
import { cn, formatRelativeTime, formatTime } from '@/lib/utils';
import { useToast } from './toast';
import { useAppStore } from '@/lib/store';
import { historyPercent, useHistoryLink } from './use-history-link';
import {
  MAX_BACKUP_BYTES,
  buildHistoryBackup,
  historyBackupFileName,
  parseHistoryBackup,
} from '@/lib/history-backup';

/**
 * 观看历史面板（IndexedDB 实时查询）。
 * 与旧版的区别：播放前按需重新拉取剧集详情，不再依赖历史记录里冗余存储的全集 URL。
 * 破坏性操作分级：清空全部走确认弹窗，删除单条支持撤销。
 */

const OPEN_HISTORY_EVENT = 'libretv:open-history';

/** anericn：从页面其他位置（如首页「继续观看」）打开顶栏的观看历史抽屉 */
export function openHistoryPanel(): void {
  window.dispatchEvent(new Event(OPEN_HISTORY_EVENT));
}

/** 顶栏注册「打开观看历史」的监听 */
export function useOpenHistoryListener(open: () => void): void {
  useEffect(() => {
    window.addEventListener(OPEN_HISTORY_EVENT, open);
    return () => window.removeEventListener(OPEN_HISTORY_EVENT, open);
  }, [open]);
}

/** 未搜索时列表默认展示的条数（DB 实存 MAX_HISTORY 条，其余靠搜索查阅） */
const VISIBLE_LIMIT = 50;

export function HistoryPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  // 全量读取（上限即 DB 淘汰上限）：默认只渲染最近若干条，搜索时覆盖更早的记录
  const history = useLiveQuery(
    () => db.history.orderBy('timestamp').reverse().limit(MAX_HISTORY).toArray(),
    [open]
  );
  const { toast } = useToast();
  const [confirmClear, setConfirmClear] = useState(false);
  const [query, setQuery] = useState('');

  // 关闭后重置搜索词：下次打开回到完整列表，不残留上次的过滤状态
  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  const keyword = query.trim().toLowerCase();
  const visible = useMemo(() => {
    const all = history ?? [];
    if (!keyword) return all.slice(0, VISIBLE_LIMIT);
    return all.filter((h) => h.title.toLowerCase().includes(keyword));
  }, [history, keyword]);

  const total = history?.length ?? 0;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="观看历史"
      width="max-w-lg"
      footer={<HistoryBackupBar canExport={total > 0} />}
      // 搜索框放在固定副标题栏：历史较长时滚动列表仍可随时改关键字
      subheader={
        total > 0 ? (
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Icon
                name="search"
                className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-faint pointer-events-none"
              />
              <input
                type="text"
                className="w-full h-9 pl-8 pr-8 rounded-lg border border-line bg-chip text-sm text-content placeholder:text-faint focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent/40"
                placeholder="搜索观看历史..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="搜索观看历史"
              />
              {query && (
                <button
                  type="button"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 rounded-full text-faint hover:text-content hover:bg-hover transition-colors"
                  onClick={() => setQuery('')}
                  aria-label="清空搜索"
                >
                  <Icon name="close" className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <button
              className="shrink-0 px-2 py-1.5 rounded-md text-xs text-faint hover:text-danger hover:bg-hover transition-colors"
              onClick={() => setConfirmClear(true)}
            >
              清空历史
            </button>
          </div>
        ) : undefined
      }
    >
      {!history ? (
        <LoadingState />
      ) : total === 0 ? (
        <EmptyState variant="plain" title="暂无观看记录" />
      ) : visible.length === 0 ? (
        <EmptyState variant="plain" title={`没有匹配「${query.trim()}」的观看记录`} />
      ) : (
        <>
          {!keyword && total > VISIBLE_LIMIT && (
            <p className="text-xs text-faint mb-2">
              共 {total} 条记录，仅显示最近 {VISIBLE_LIMIT} 条，可用上方搜索查找更早的记录
            </p>
          )}
          <ul className="space-y-2">
            {visible.map((item) => (
              <HistoryItem key={`${item.sourceKey}_${item.vodId}`} item={item} />
            ))}
          </ul>
        </>
      )}

      {/* 重操作：清空不可撤销，先确认并说明数量 */}
      <ConfirmDialog
        open={confirmClear}
        danger
        title="清空全部观看历史？"
        message={history ? `将删除 ${history.length} 条观看记录，此操作不可撤销。` : undefined}
        confirmLabel="清空"
        onCancel={() => setConfirmClear(false)}
        onConfirm={() => {
          void clearAllHistory().then(() => toast('观看历史已清空', 'success'));
          setConfirmClear(false);
        }}
      />
    </Drawer>
  );
}

function HistoryItem({ item }: { item: HistoryEntry }) {
  // 精确订阅：整份 useAppStore() 会让每条历史在任意 store 变化（搜索健康度、测活写回等）时重渲染
  const imageProxyMode = useAppStore((s) => s.imageProxyMode);
  const customImageProxy = useAppStore((s) => s.customImageProxy);
  const { toast } = useToast();
  const [imgFailed, setImgFailed] = useState(false);
  const link = useHistoryLink(item);

  const percent = historyPercent(item);
  const hasPercent = percent !== null;

  const remove = () => {
    void removeHistory(item.sourceKey, item.vodId).then(() => {
      // 轻操作：给撤销窗口，恢复时写回原记录
      toast('已删除该记录', 'info', {
        action: {
          label: '撤销',
          onClick: () => {
            void upsertHistory({
              sourceKey: item.sourceKey,
              sourceUrl: item.sourceUrl,
              vodId: item.vodId,
              title: item.title,
              pic: item.pic,
              episodeIndex: item.episodeIndex,
              totalEpisodes: item.totalEpisodes,
              playbackPosition: item.playbackPosition,
              duration: item.duration,
              timestamp: item.timestamp,
            }).then(() => toast('已恢复', 'success'));
          },
        },
      });
    });
  };

  return (
    <li className="relative group">
      <Link
        href={link.href}
        onClick={link.onClick}
        className="block bg-card hover:bg-hover rounded-lg p-3 pr-10 transition-colors"
      >
        <div className="flex items-center gap-3">
          {item.pic && !imgFailed ? (
            <SmartImage
              url={item.pic}
              mode={imageProxyMode}
              customProxy={customImageProxy}
              alt=""
              className="w-10 h-14 object-cover rounded bg-chip"
              onExhausted={() => setImgFailed(true)}
            />
          ) : (
            <div className="w-10 h-14 rounded bg-chip flex items-center justify-center shrink-0">
              <svg className="w-4 h-4 text-faint" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 4v16m10-16v16M7 8h10M7 12h10" />
              </svg>
            </div>
          )}
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium text-content truncate">{item.title}</div>
            <div className="text-xs text-faint mt-0.5 flex items-center gap-1.5 flex-wrap">
              {item.totalEpisodes > 0 && <span>第 {item.episodeIndex + 1}/{item.totalEpisodes} 集</span>}
              {hasPercent && <span>· {formatTime(item.playbackPosition)}</span>}
              <span>· {formatRelativeTime(item.timestamp)}</span>
            </div>
            {hasPercent && (
              <div className="mt-1.5 h-1 bg-hover rounded-full overflow-hidden">
                <div className="h-full bg-accent" style={{ width: `${percent}%` }} />
              </div>
            )}
          </div>
        </div>
      </Link>
      <button
        className={cn(
          'absolute right-2 top-2 p-2 rounded-full text-faint hover:text-danger',
          // 触屏没有悬停：常显，否则手机上找不到删除按钮
          'opacity-0 group-hover:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity'
        )}
        aria-label="删除记录"
        title="删除记录（可在提示中撤销）"
        onClick={remove}
      >
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
        </svg>
      </button>
    </li>
  );
}

/**
 * anericn：观看历史备份。记录只存在这个浏览器里，清缓存、换浏览器前导出一份，之后再导回来。
 * 导入按更新时间合并，不会用旧记录覆盖本机更新的，所以不需要确认弹窗。
 */
function HistoryBackupBar({ canExport }: { canExport: boolean }) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);

  const doExport = async () => {
    try {
      const { history, progress } = await readHistoryForBackup();
      const backup = buildHistoryBackup(history, progress);
      const blob = new Blob([JSON.stringify(backup)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = historyBackupFileName();
      a.click();
      // Safari 在 click 之后才开始读 blob，立刻释放会下载失败
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast(`已导出 ${history.length} 部剧的观看记录`, 'success');
    } catch (err) {
      toast(`导出失败：${err instanceof Error ? err.message : '未知错误'}`, 'error');
    }
  };

  const doImport = async (file: File) => {
    if (file.size > MAX_BACKUP_BYTES) {
      toast('文件太大，不像是观看历史备份', 'error');
      return;
    }
    setBusy(true);
    try {
      const parsed = parseHistoryBackup(await file.text());
      const written = await importHistoryBackup(parsed);
      const skipped = parsed.skipped > 0 ? `，跳过 ${parsed.skipped} 条无效记录` : '';
      if (written.history === 0 && written.progress === 0) {
        toast(`备份里的记录都不比本机新，没有变化${skipped}`, 'info');
      } else {
        toast(`已导入 ${written.history} 部剧、${written.progress} 集的播放进度${skipped}`, 'success');
      }
    } catch (err) {
      toast(`导入失败：${err instanceof Error ? err.message : '未知错误'}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex items-center gap-2">
      <p className="flex-1 min-w-0 text-[11px] leading-snug text-faint">记录只存在本机浏览器，换设备或清缓存前可先导出</p>
      <button type="button" className="btn-ghost btn-sm text-xs shrink-0" disabled={!canExport} onClick={() => void doExport()}>
        导出
      </button>
      <label className={cn('btn-ghost btn-sm text-xs shrink-0 cursor-pointer', busy && 'pointer-events-none opacity-60')}>
        {busy ? '导入中…' : '导入'}
        <input
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void doImport(f);
            e.target.value = '';
          }}
        />
      </label>
    </div>
  );
}
