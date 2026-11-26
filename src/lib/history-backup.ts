import type { HistoryEntry, ProgressEntry } from './db';

/**
 * anericn：观看历史的备份文件（导出 / 导入）。
 *
 * 文件里是本机 IndexedDB 的两张表：history（每部剧一条，记到第几集）和
 * progress（每集的播放位置）。导入时按「更新的那条为准」合并，不会覆盖本机更新的记录。
 * 文件来自用户手里，按不可信输入逐条校验，坏条目跳过而不是整份拒收。
 */

export const HISTORY_BACKUP_KIND = 'libretv-history';
export const HISTORY_BACKUP_VERSION = 1;

/** 文件大小上限：100 条历史 + 几千条进度远小于这个值 */
export const MAX_BACKUP_BYTES = 5 * 1024 * 1024;
const MAX_HISTORY_ROWS = 1000;
const MAX_PROGRESS_ROWS = 20000;
const MAX_TITLE_LENGTH = 200;
const MAX_URL_LENGTH = 2048;
const MAX_KEY_LENGTH = 512;
const MAX_EPISODE_INDEX = 10000;
/** 时间戳最多允许比本机快一天（时钟误差），更大的说明文件坏了，会永远排在最前 */
const MAX_CLOCK_SKEW_MS = 24 * 60 * 60 * 1000;

export interface HistoryBackup {
  kind: typeof HISTORY_BACKUP_KIND;
  version: number;
  exportedAt: number;
  history: HistoryEntry[];
  progress: ProgressEntry[];
}

export interface ParsedBackup {
  history: HistoryEntry[];
  progress: ProgressEntry[];
  /** 校验没通过、被跳过的条目数 */
  skipped: number;
}

export function buildHistoryBackup(
  history: HistoryEntry[],
  progress: ProgressEntry[],
  now: number = Date.now()
): HistoryBackup {
  return {
    kind: HISTORY_BACKUP_KIND,
    version: HISTORY_BACKUP_VERSION,
    exportedAt: now,
    history: [...history].sort((a, b) => b.timestamp - a.timestamp),
    progress,
  };
}

/** 下载文件名：libretv-history-2026-11-26.json */
export function historyBackupFileName(now: number = Date.now()): string {
  const d = new Date(now);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `libretv-history-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.json`;
}

/** 解析备份文件；格式不对时抛出可以直接展示给用户的错误 */
export function parseHistoryBackup(text: string, now: number = Date.now()): ParsedBackup {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('文件不是有效的 JSON');
  }
  if (!isRecord(data) || data.kind !== HISTORY_BACKUP_KIND) {
    throw new Error('这不是 LibreTV 的观看历史备份文件');
  }
  if (typeof data.version !== 'number' || data.version > HISTORY_BACKUP_VERSION) {
    throw new Error('备份文件来自更新的版本，请先更新站点');
  }
  const allHistory: unknown[] = Array.isArray(data.history) ? data.history : [];
  const allProgress: unknown[] = Array.isArray(data.progress) ? data.progress : [];
  const latest = now + MAX_CLOCK_SKEW_MS;

  const history = allHistory
    .slice(0, MAX_HISTORY_ROWS)
    .map((raw) => toHistoryEntry(raw, latest))
    .filter((e): e is HistoryEntry => e !== null);
  const progress = allProgress
    .slice(0, MAX_PROGRESS_ROWS)
    .map((raw) => toProgressEntry(raw, latest))
    .filter((e): e is ProgressEntry => e !== null);
  return {
    history,
    progress,
    // 超出行数上限被截掉的也算跳过
    skipped: allHistory.length - history.length + allProgress.length - progress.length,
  };
}

/** 同一部剧两边都有时留时间更新的那条；结果按时间倒序并截到 max 条 */
export function mergeHistory(existing: HistoryEntry[], incoming: HistoryEntry[], max: number): HistoryEntry[] {
  const byId = new Map(existing.map((e) => [e.id, e]));
  for (const entry of incoming) {
    const current = byId.get(entry.id);
    if (!current || entry.timestamp > current.timestamp) byId.set(entry.id, entry);
  }
  return [...byId.values()].sort((a, b) => b.timestamp - a.timestamp).slice(0, max);
}

/** 只返回需要写入的进度：本机没有，或备份里的更新 */
export function progressToWrite(existing: ProgressEntry[], incoming: ProgressEntry[]): ProgressEntry[] {
  const byKey = new Map(existing.map((e) => [e.key, e]));
  const latest = new Map<string, ProgressEntry>();
  for (const entry of incoming) {
    const seen = latest.get(entry.key) ?? byKey.get(entry.key);
    if (!seen || entry.updatedAt > seen.updatedAt) latest.set(entry.key, entry);
  }
  return [...latest.values()];
}

function toHistoryEntry(raw: unknown, latest: number): HistoryEntry | null {
  if (!isRecord(raw)) return null;
  const sourceKey = shortString(raw.sourceKey, MAX_KEY_LENGTH);
  const vodId = typeof raw.vodId === 'number' ? String(raw.vodId) : shortString(raw.vodId, MAX_KEY_LENGTH);
  const title = shortString(raw.title, MAX_TITLE_LENGTH);
  if (!sourceKey || !vodId || !title) return null;
  const timestamp = finiteAtLeast(raw.timestamp, 1);
  const episodeIndex = finiteAtLeast(raw.episodeIndex, 0);
  if (timestamp === null || timestamp > latest) return null;
  if (episodeIndex === null || !Number.isInteger(episodeIndex) || episodeIndex > MAX_EPISODE_INDEX) return null;

  const entry: HistoryEntry = {
    id: `${sourceKey}_${vodId}`,
    sourceKey,
    vodId,
    title,
    episodeIndex,
    totalEpisodes: finiteAtLeast(raw.totalEpisodes, 0) ?? 0,
    playbackPosition: finiteAtLeast(raw.playbackPosition, 0) ?? 0,
    duration: finiteAtLeast(raw.duration, 0) ?? 0,
    timestamp,
  };
  const pic = httpUrl(raw.pic);
  const sourceUrl = httpUrl(raw.sourceUrl);
  if (pic) entry.pic = pic;
  if (sourceUrl) entry.sourceUrl = sourceUrl;
  return entry;
}

function toProgressEntry(raw: unknown, latest: number): ProgressEntry | null {
  if (!isRecord(raw)) return null;
  const key = shortString(raw.key, MAX_KEY_LENGTH);
  const position = finiteAtLeast(raw.position, 0);
  const duration = finiteAtLeast(raw.duration, 0);
  const updatedAt = finiteAtLeast(raw.updatedAt, 1);
  if (!key || position === null || !duration || updatedAt === null || updatedAt > latest) return null;
  return { key, position, duration, updatedAt };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function shortString(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= max ? trimmed : null;
}

function finiteAtLeast(value: unknown, min: number): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= min ? value : null;
}

/** 海报 / 源地址只接受 http(s)，防止导入的文件塞进别的协议 */
function httpUrl(value: unknown): string | null {
  const s = shortString(value, MAX_URL_LENGTH);
  return s && /^https?:\/\//i.test(s) ? s : null;
}
