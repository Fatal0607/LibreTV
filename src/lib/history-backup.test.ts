import { describe, expect, it } from 'vitest';
import type { HistoryEntry, ProgressEntry } from './db';
import {
  HISTORY_BACKUP_KIND,
  buildHistoryBackup,
  historyBackupFileName,
  mergeHistory,
  parseHistoryBackup,
  progressToWrite,
} from './history-backup';

function entry(overrides: Partial<HistoryEntry> = {}): HistoryEntry {
  const base = {
    sourceKey: 'srv_a',
    vodId: '100',
    title: '繁花',
    pic: 'https://img.example.com/a.jpg',
    episodeIndex: 2,
    totalEpisodes: 30,
    playbackPosition: 600,
    duration: 2800,
    timestamp: 1_700_000_000_000,
    ...overrides,
  };
  return { id: `${base.sourceKey}_${base.vodId}`, ...base };
}

function progress(overrides: Partial<ProgressEntry> = {}): ProgressEntry {
  return { key: 'srv_a_100_2', position: 600, duration: 2800, updatedAt: 1_700_000_000_000, ...overrides };
}

describe('buildHistoryBackup / parseHistoryBackup', () => {
  it('导出再导入得到同样的数据', () => {
    const backup = buildHistoryBackup([entry()], [progress()], 123);
    const parsed = parseHistoryBackup(JSON.stringify(backup));
    expect(backup.kind).toBe(HISTORY_BACKUP_KIND);
    expect(backup.exportedAt).toBe(123);
    expect(parsed.history).toEqual([entry()]);
    expect(parsed.progress).toEqual([progress()]);
    expect(parsed.skipped).toBe(0);
  });

  it('历史按时间倒序导出', () => {
    const older = entry({ vodId: '1', timestamp: 1 });
    const newer = entry({ vodId: '2', timestamp: 2 });
    expect(buildHistoryBackup([older, newer], []).history.map((e) => e.vodId)).toEqual(['2', '1']);
  });

  it('不是 JSON / 不是备份文件 / 版本过新时给出可读的错误', () => {
    expect(() => parseHistoryBackup('not json')).toThrow('不是有效的 JSON');
    expect(() => parseHistoryBackup('{"kind":"other"}')).toThrow('不是 LibreTV 的观看历史备份文件');
    expect(() => parseHistoryBackup(JSON.stringify({ kind: HISTORY_BACKUP_KIND, version: 99 }))).toThrow(
      '更新的版本'
    );
  });

  it('跳过缺字段或类型不对的条目，其余照常导入', () => {
    const text = JSON.stringify({
      kind: HISTORY_BACKUP_KIND,
      version: 1,
      history: [entry(), { title: '没有源' }, entry({ vodId: '2', episodeIndex: -1 }), 'junk'],
      progress: [progress(), progress({ duration: 0 }), { key: 'x' }],
    });
    const parsed = parseHistoryBackup(text);
    expect(parsed.history).toHaveLength(1);
    expect(parsed.progress).toHaveLength(1);
    expect(parsed.skipped).toBe(5);
  });

  it('id 按 sourceKey 和 vodId 重新生成，数字 vodId 转成字符串', () => {
    const raw = { ...entry(), id: 'forged', vodId: 42 };
    const text = JSON.stringify({ kind: HISTORY_BACKUP_KIND, version: 1, history: [raw], progress: [] });
    const [parsed] = parseHistoryBackup(text).history;
    expect(parsed.vodId).toBe('42');
    expect(parsed.id).toBe('srv_a_42');
  });

  it('时间戳比本机快一天以上、集数离谱的条目跳过', () => {
    const now = 1_700_000_000_000;
    const text = JSON.stringify({
      kind: HISTORY_BACKUP_KIND,
      version: 1,
      history: [entry({ timestamp: now }), entry({ vodId: '2', timestamp: 1e15 }), entry({ vodId: '3', episodeIndex: 1e6 })],
      progress: [progress({ updatedAt: now }), progress({ key: 'b', updatedAt: 1e15 })],
    });
    const parsed = parseHistoryBackup(text, now);
    expect(parsed.history.map((e) => e.vodId)).toEqual(['100']);
    expect(parsed.progress).toHaveLength(1);
    expect(parsed.skipped).toBe(3);
  });

  it('超出行数上限的条目计入跳过数', () => {
    const many = Array.from({ length: 1005 }, (_, i) => entry({ vodId: String(i) }));
    const parsed = parseHistoryBackup(JSON.stringify({ kind: HISTORY_BACKUP_KIND, version: 1, history: many, progress: [] }));
    expect(parsed.history).toHaveLength(1000);
    expect(parsed.skipped).toBe(5);
  });

  it('海报和源地址只保留 http(s)', () => {
    const raw = entry({ pic: 'javascript:alert(1)', sourceUrl: 'ftp://x' });
    const text = JSON.stringify({ kind: HISTORY_BACKUP_KIND, version: 1, history: [raw], progress: [] });
    const [parsed] = parseHistoryBackup(text).history;
    expect(parsed.pic).toBeUndefined();
    expect(parsed.sourceUrl).toBeUndefined();
  });
});

describe('mergeHistory', () => {
  it('同一部剧保留时间更新的那条', () => {
    const local = entry({ episodeIndex: 5, timestamp: 200 });
    const imported = entry({ episodeIndex: 1, timestamp: 100 });
    expect(mergeHistory([local], [imported], 100)).toEqual([local]);
    expect(mergeHistory([imported], [local], 100)).toEqual([local]);
  });

  it('合并后按时间倒序截到上限', () => {
    const merged = mergeHistory(
      [entry({ vodId: '1', timestamp: 1 }), entry({ vodId: '2', timestamp: 3 })],
      [entry({ vodId: '3', timestamp: 2 })],
      2
    );
    expect(merged.map((e) => e.vodId)).toEqual(['2', '3']);
  });
});

describe('progressToWrite', () => {
  it('只写本机没有或更新的进度', () => {
    const existing = [progress({ key: 'a', updatedAt: 200 }), progress({ key: 'b', updatedAt: 100 })];
    const incoming = [
      progress({ key: 'a', updatedAt: 150 }),
      progress({ key: 'b', updatedAt: 300 }),
      progress({ key: 'c', updatedAt: 50 }),
    ];
    expect(progressToWrite(existing, incoming).map((p) => p.key).sort()).toEqual(['b', 'c']);
  });

  it('备份里同一集出现多次时取最新的一条', () => {
    const incoming = [progress({ key: 'a', updatedAt: 1, position: 10 }), progress({ key: 'a', updatedAt: 2, position: 20 })];
    expect(progressToWrite([], incoming)).toEqual([progress({ key: 'a', updatedAt: 2, position: 20 })]);
  });
});

describe('historyBackupFileName', () => {
  it('带本地日期', () => {
    expect(historyBackupFileName(new Date(2026, 10, 26, 12).getTime())).toBe('libretv-history-2026-11-26.json');
  });
});
