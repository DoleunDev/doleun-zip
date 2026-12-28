import { describe, expect, it } from 'vitest';
import {
  emptyProgressMetrics,
  formatElapsed,
  formatRemaining,
  formatSpeed,
  progressPercentage,
  progressRatio,
  progressSizeText,
} from './progress';

describe('progress formatting', () => {
  it('formats elapsed time in minutes and seconds', () => {
    expect(formatElapsed(0)).toBe('00:00');
    expect(formatElapsed(12_900)).toBe('00:12');
    expect(formatElapsed(65_000)).toBe('01:05');
    expect(formatElapsed(3_725_000)).toBe('1:02:05');
  });

  it('formats recent speed with Korean units', () => {
    expect(formatSpeed(0)).toBe('0 B/초');
    expect(formatSpeed(1536)).toBe('1.5 KB/초');
    expect(formatSpeed(12 * 1024 * 1024)).toBe('12.0 MB/초');
  });

  it('formats remaining time states', () => {
    expect(formatRemaining('calculating', null)).toBe('계산 중…');
    expect(formatRemaining('unavailable', null)).toBeNull();
    expect(formatRemaining('ready', 0)).toBe('약 0초 남음');
    expect(formatRemaining('ready', 40)).toBe('약 40초 남음');
    expect(formatRemaining('ready', 120)).toBe('약 2분 남음');
    expect(formatRemaining('ready', 3720)).toBe('약 1시간 2분 남음');
  });

  it('computes byte-based progress safely', () => {
    expect(progressRatio(0, 0)).toBe(0);
    expect(progressRatio(500, 1000)).toBe(0.5);
    expect(progressRatio(1200, 1000)).toBe(1);
    expect(progressPercentage(1, 3)).toBe(33);
    expect(progressSizeText(512, 1024)).toBe('50% · 512 B / 1.0 KB');
  });

  it('starts with unavailable empty metrics', () => {
    expect(emptyProgressMetrics()).toEqual({
      processedBytes: 0,
      totalBytes: 0,
      elapsedMs: 0,
      speedBytesPerSecond: 0,
      remainingSeconds: null,
      remainingState: 'unavailable',
    });
  });
});
