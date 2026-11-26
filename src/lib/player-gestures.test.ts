import { describe, expect, it } from 'vitest';
import {
  SWIPE_FULL_WIDTH_SECONDS,
  classifyPan,
  formatSeekDelta,
  progressRatio,
  swipeSeekTarget,
} from './player-gestures';

describe('classifyPan', () => {
  it('位移在阈值内时仍是 pending（点按 / 长按）', () => {
    expect(classifyPan(0, 0)).toBe('pending');
    expect(classifyPan(6, -7)).toBe('pending');
  });

  it('横向明显占优判为快进', () => {
    expect(classifyPan(30, 5)).toBe('seek');
    expect(classifyPan(-40, 20)).toBe('seek');
  });

  it('纵向或斜向交给浏览器滚动', () => {
    expect(classifyPan(5, 30)).toBe('scroll');
    expect(classifyPan(20, 20)).toBe('scroll');
  });
});

describe('progressRatio', () => {
  it('按进度条左边界和宽度换算并夹在 0~1', () => {
    expect(progressRatio(150, 100, 200)).toBe(0.25);
    expect(progressRatio(50, 100, 200)).toBe(0);
    expect(progressRatio(400, 100, 200)).toBe(1);
  });

  it('宽度为 0（进度条未布局）时返回 0', () => {
    expect(progressRatio(150, 100, 0)).toBe(0);
  });
});

describe('swipeSeekTarget', () => {
  it('长视频：满宽对应固定秒数', () => {
    expect(swipeSeekTarget(600, 400, 800, 2800)).toBe(600 + SWIPE_FULL_WIDTH_SECONDS / 2);
    expect(swipeSeekTarget(600, -800, 800, 2800)).toBe(600 - SWIPE_FULL_WIDTH_SECONDS);
  });

  it('短视频：满宽按总时长封顶', () => {
    expect(swipeSeekTarget(10, 400, 800, 60)).toBe(40);
  });

  it('结果夹在 [0, duration]', () => {
    expect(swipeSeekTarget(5, -800, 800, 2800)).toBe(0);
    expect(swipeSeekTarget(2790, 800, 800, 2800)).toBe(2800);
  });

  it('时长或宽度无效时保持原位', () => {
    expect(swipeSeekTarget(30, 200, 800, NaN)).toBe(30);
    expect(swipeSeekTarget(30, 200, 0, 100)).toBe(30);
  });
});

describe('formatSeekDelta', () => {
  it('带正负号的分:秒', () => {
    expect(formatSeekDelta(90)).toBe('+1:30');
    expect(formatSeekDelta(-5.4)).toBe('-0:05');
    expect(formatSeekDelta(0)).toBe('+0:00');
  });
});
