/**
 * anericn：播放器触控手势的纯计算部分（DOM 接线见 components/player-touch.ts）。
 *
 * 为什么不用 ArtPlayer 自带的手势：它按 UA 判断「是不是手机」，桌面版 UA 的平板
 * 只会走鼠标事件，手指拖进度条完全没反应；进度条也没设 touch-action，全屏时横向
 * 拖动容易被浏览器拿去当系统手势。这里改用 Pointer Events，按指针类型而不是 UA 分流。
 */

/** 手指移动超过这个距离（px）才算「滑动」，之内仍视为点按 / 长按 */
export const TOUCH_SLOP_PX = 10;
/** 横向位移要明显大于纵向才算「横滑快进」，否则交给浏览器做纵向滚动 */
export const HORIZONTAL_DOMINANCE = 1.2;
/** 横滑满一个播放器宽度对应的秒数（短片按总时长封顶） */
export const SWIPE_FULL_WIDTH_SECONDS = 120;
/** 长按多久进入倍速 */
export const LONG_PRESS_MS = 500;
/** 长按倍速 */
export const LONG_PRESS_RATE = 3;

export type PanIntent = 'pending' | 'seek' | 'scroll';

/** 根据位移判断这次触摸的意图：还没超过阈值时保持 pending */
export function classifyPan(dx: number, dy: number): PanIntent {
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ax < TOUCH_SLOP_PX && ay < TOUCH_SLOP_PX) return 'pending';
  return ax > ay * HORIZONTAL_DOMINANCE ? 'seek' : 'scroll';
}

/** 指针横坐标在进度条上的比例，夹在 [0, 1] */
export function progressRatio(clientX: number, left: number, width: number): number {
  if (!(width > 0)) return 0;
  return clamp((clientX - left) / width, 0, 1);
}

/** 横滑快进：起点时间 + 位移换算的秒数，夹在 [0, duration] */
export function swipeSeekTarget(
  startTime: number,
  dx: number,
  playerWidth: number,
  duration: number
): number {
  if (!(duration > 0) || !(playerWidth > 0)) return startTime;
  const span = Math.min(duration, SWIPE_FULL_WIDTH_SECONDS);
  return clamp(startTime + (dx / playerWidth) * span, 0, duration);
}

/** 「+1:30」「-0:05」这类相对位移文案 */
export function formatSeekDelta(seconds: number): string {
  const sign = seconds < 0 ? '-' : '+';
  const total = Math.round(Math.abs(seconds));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${sign}${m}:${String(s).padStart(2, '0')}`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
