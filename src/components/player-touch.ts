import { formatTime } from '@/lib/utils';
import {
  LONG_PRESS_MS,
  LONG_PRESS_RATE,
  classifyPan,
  formatSeekDelta,
  progressRatio,
  swipeSeekTarget,
  type PanIntent,
} from '@/lib/player-gestures';

/**
 * anericn：播放器的进度条拖动与触控手势（替代 ArtPlayer 自带的那一套）。
 *
 * - 进度条：在 .art-progress 里盖一层命中区，touch-action:none + 指针捕获，
 *   鼠标、手指、触控笔都能拖；拖动中只预览位置，松手才跳转（HLS 连续跳转会反复拉分片）。
 *   跳转直接写 currentTime：art.seek 会再弹一条 ArtPlayer 自己的时间提示，和这里的重复。
 *   命中区拦下 mousedown/touchstart/click，ArtPlayer 原有的拖动逻辑不再生效。
 * - 视频画面（仅手指）：横滑快进/快退（松手生效）、长按 3 倍速；
 *   纵向滑动交给浏览器滚动页面（touch-action: pan-y）。
 *
 * 依赖 ArtPlayer 的公开接口：template.$player/$progress、duration/currentTime、
 * controls.show、emit('setBar', 'played', ratio)、on/off 事件。
 */

/** 只声明用到的 ArtPlayer 成员，避免整份 any */
export interface TouchArt {
  template: { $player: HTMLElement; $progress: HTMLElement };
  video: HTMLVideoElement;
  duration: number;
  currentTime: number;
  controls: { show: boolean };
  emit(name: string, ...args: unknown[]): void;
  on(name: string, fn: (...args: unknown[]) => void): void;
  off(name: string, fn: (...args: unknown[]) => void): void;
}

export interface PlayerTouchOptions {
  /** 在播放器内部显示提示（全屏时也可见） */
  showHint(text: string): void;
}

/** 这些区域的触摸不当作画面手势：控制栏、设置面板、我们自己的按钮 */
const GESTURE_EXCLUDE = '.art-bottom, .art-settings, .art-contextmenus, .art-info, button, a, input, [data-no-gesture]';

const HIT_CLASS = 'art-progress-hit';

export function attachPlayerTouch(art: TouchArt, opts: PlayerTouchOptions): () => void {
  const detachProgress = attachProgressDrag(art, opts);
  const detachSurface = attachSurfaceGestures(art, opts);
  return () => {
    detachProgress();
    detachSurface();
  };
}

function hasDuration(art: TouchArt): boolean {
  return Number.isFinite(art.duration) && art.duration > 0;
}

function timeLabel(art: TouchArt, seconds: number): string {
  return `${formatTime(seconds)} / ${formatTime(art.duration)}`;
}

// —— 进度条 ——

function attachProgressDrag(art: TouchArt, opts: PlayerTouchOptions): () => void {
  const { $player, $progress } = art.template;
  const hit = document.createElement('div');
  hit.className = HIT_CLASS;
  hit.setAttribute('data-no-gesture', '');

  let pointerId: number | null = null;
  let ratio = 0;

  const ensureHit = () => {
    if (!hit.isConnected) $progress.appendChild(hit);
  };

  const preview = (e: PointerEvent) => {
    const rect = $progress.getBoundingClientRect();
    ratio = progressRatio(e.clientX, rect.left, rect.width);
    art.emit('setBar', 'played', ratio);
    opts.showHint(timeLabel(art, ratio * art.duration));
  };

  const end = (commit: boolean) => {
    if (pointerId === null) return;
    pointerId = null;
    $player.classList.remove('art-progress-dragging');
    // 拖动中换集时 duration 可能变成 NaN，给 currentTime 赋 NaN 会抛错
    if (!hasDuration(art)) return;
    if (commit) {
      art.currentTime = ratio * art.duration;
    } else {
      art.emit('setBar', 'played', art.currentTime / art.duration);
    }
  };

  const onDown = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (!hasDuration(art)) return;
    // 上一次拖动的结束事件丢了（极少见）：先收尾再开始，不让进度条从此点不动
    if (pointerId !== null) end(false);
    e.preventDefault();
    e.stopPropagation();
    pointerId = e.pointerId;
    try {
      hit.setPointerCapture(e.pointerId);
    } catch {
      // 个别浏览器在元素刚被移动时会抛错；移动和松手在 window 上监听，不捕获也能拖完
    }
    $player.classList.add('art-progress-dragging');
    art.controls.show = true;
    preview(e);
  };
  const onMove = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    e.preventDefault();
    preview(e);
  };
  const onUp = (e: PointerEvent) => {
    if (e.pointerId === pointerId) end(true);
  };
  const onCancel = (e: PointerEvent) => {
    if (e.pointerId === pointerId) end(false);
  };
  // 拖动中视频仍在播放，timeupdate 会把进度条拉回当前时间；这里压回手指位置
  const holdBar = () => {
    if (pointerId !== null) art.emit('setBar', 'played', ratio);
  };
  // 不让 ArtPlayer 的进度条处理器再收到这些事件，否则会和这里各 seek 一次
  const swallow = (e: Event) => e.stopPropagation();
  const swallowed = ['mousedown', 'touchstart', 'touchmove', 'click'] as const;

  ensureHit();
  hit.addEventListener('pointerdown', onDown);
  // 移动和松手挂在 window：捕获成功时事件从 hit 冒泡上来，捕获失败时指针离开命中区也收得到
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
  // 非松手导致的捕获丢失（如拖动中命中区被重新挂载）按取消处理，不误跳转；
  // 正常松手时 pointerup 先到，这里已是空操作
  hit.addEventListener('lostpointercapture', onCancel);
  swallowed.forEach((name) => hit.addEventListener(name, swallow));
  art.on('video:timeupdate', holdBar);
  // 全屏切换 / 尺寸变化时 ArtPlayer 可能重绘进度条内部，命中区要补回去
  art.on('fullscreen', ensureHit);
  art.on('fullscreenWeb', ensureHit);
  art.on('resize', ensureHit);

  return () => {
    end(false);
    hit.removeEventListener('pointerdown', onDown);
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    hit.removeEventListener('lostpointercapture', onCancel);
    swallowed.forEach((name) => hit.removeEventListener(name, swallow));
    art.off('video:timeupdate', holdBar);
    art.off('fullscreen', ensureHit);
    art.off('fullscreenWeb', ensureHit);
    art.off('resize', ensureHit);
    hit.remove();
  };
}

// —— 画面手势（仅手指） ——

interface SurfaceTouch {
  pointerId: number;
  x: number;
  y: number;
  startTime: number;
  intent: PanIntent | 'longpress';
  target: number;
}

function attachSurfaceGestures(art: TouchArt, opts: PlayerTouchOptions): () => void {
  const { $player } = art.template;
  let touch: SurfaceTouch | null = null;
  let longPressTimer: ReturnType<typeof setTimeout> | null = null;
  let originalRate = 1;
  /** 长按松手后只吞掉紧跟着的那一次 click；0 表示不吞 */
  let suppressClickUntil = 0;

  const clearTimer = () => {
    if (longPressTimer) clearTimeout(longPressTimer);
    longPressTimer = null;
  };

  const endLongPress = () => {
    art.video.playbackRate = originalRate;
    opts.showHint(`${originalRate} 倍速`);
    // 长按松手后浏览器可能补发一次 click，会被 ArtPlayer 当成「点按切换控制栏」
    suppressClickUntil = Date.now() + 400;
  };

  const restoreBar = () => {
    if (hasDuration(art)) art.emit('setBar', 'played', art.currentTime / art.duration);
  };

  const onDown = (e: PointerEvent) => {
    if (e.pointerType !== 'touch' || !e.isPrimary) return;
    if ((e.target as Element | null)?.closest?.(GESTURE_EXCLUDE)) return;
    // 上一次的松手 / 取消事件丢了：先收尾（还原倍速），不让之后的手势全部失效
    if (touch) finish(false);
    touch = {
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      startTime: art.currentTime,
      intent: 'pending',
      target: art.currentTime,
    };
    if (art.video.paused) return;
    longPressTimer = setTimeout(() => {
      longPressTimer = null;
      if (!touch || touch.intent !== 'pending' || art.video.paused) return;
      touch.intent = 'longpress';
      originalRate = art.video.playbackRate;
      art.video.playbackRate = LONG_PRESS_RATE;
      opts.showHint(`${LONG_PRESS_RATE} 倍速`);
    }, LONG_PRESS_MS);
  };

  const onMove = (e: PointerEvent) => {
    if (!touch || e.pointerId !== touch.pointerId) return;
    const dx = e.clientX - touch.x;
    const dy = e.clientY - touch.y;
    if (touch.intent === 'pending') {
      const intent = classifyPan(dx, dy);
      if (intent === 'pending') return;
      clearTimer();
      touch.intent = intent === 'seek' && hasDuration(art) ? 'seek' : 'scroll';
    }
    if (touch.intent !== 'seek') return;
    touch.target = swipeSeekTarget(touch.startTime, dx, $player.clientWidth, art.duration);
    art.emit('setBar', 'played', touch.target / art.duration);
    opts.showHint(`${formatSeekDelta(touch.target - touch.startTime)}  ${timeLabel(art, touch.target)}`);
  };

  const finish = (commit: boolean) => {
    if (!touch) return;
    clearTimer();
    if (touch.intent === 'longpress') endLongPress();
    if (touch.intent === 'seek') {
      if (commit && hasDuration(art)) art.currentTime = touch.target;
      else restoreBar();
    }
    touch = null;
  };

  const onUp = (e: PointerEvent) => {
    if (touch && e.pointerId === touch.pointerId) finish(true);
  };
  const onCancel = (e: PointerEvent) => {
    if (touch && e.pointerId === touch.pointerId) finish(false);
  };
  const holdBar = () => {
    if (touch?.intent === 'seek' && hasDuration(art)) {
      art.emit('setBar', 'played', touch.target / art.duration);
    }
  };
  const onClickCapture = (e: MouseEvent) => {
    if (!suppressClickUntil) return;
    const suppress = Date.now() < suppressClickUntil;
    suppressClickUntil = 0;
    if (suppress) {
      e.stopPropagation();
      e.preventDefault();
    }
  };
  // 切应用、锁屏、系统手势时可能收不到 pointerup：离开页面就按取消收尾，倍速不会卡在 3x
  const onLeave = () => {
    if (document.visibilityState === 'hidden' || !document.hasFocus()) finish(false);
  };
  // ArtPlayer 的 contextmenu 组件只在桌面端初始化，长按会连带呼出系统菜单/气泡；
  // 播放器表面没有可用的原生菜单，统一抑制
  const onContextMenu = (e: Event) => e.preventDefault();

  // 纵向滑动仍可滚动页面，横向留给快进手势
  $player.style.touchAction = 'pan-y';
  $player.addEventListener('pointerdown', onDown);
  $player.addEventListener('pointermove', onMove);
  $player.addEventListener('pointerup', onUp);
  $player.addEventListener('pointercancel', onCancel);
  $player.addEventListener('click', onClickCapture, true);
  $player.addEventListener('contextmenu', onContextMenu);
  window.addEventListener('blur', onLeave);
  document.addEventListener('visibilitychange', onLeave);
  art.on('video:timeupdate', holdBar);

  return () => {
    if (touch?.intent === 'longpress') art.video.playbackRate = originalRate;
    clearTimer();
    touch = null;
    $player.style.touchAction = '';
    $player.removeEventListener('pointerdown', onDown);
    $player.removeEventListener('pointermove', onMove);
    $player.removeEventListener('pointerup', onUp);
    $player.removeEventListener('pointercancel', onCancel);
    $player.removeEventListener('click', onClickCapture, true);
    $player.removeEventListener('contextmenu', onContextMenu);
    window.removeEventListener('blur', onLeave);
    document.removeEventListener('visibilitychange', onLeave);
    art.off('video:timeupdate', holdBar);
  };
}
