import { describe, expect, it } from 'vitest';
import { createWheelPager, normalizeWheelDelta } from './wheelPager';

describe('createWheelPager', () => {
  it('turns one page per large wheel input', () => {
    const pager = createWheelPager();
    expect(pager.push(100, 0)).toBe(1);
    expect(pager.push(-100, 1000)).toBe(-1);
  });

  it('accumulates small deltas until the threshold and turns once', () => {
    const pager = createWheelPager();
    expect(pager.push(20, 0)).toBe(0);
    expect(pager.push(19, 10)).toBe(0);
    expect(pager.push(1, 20)).toBe(1);
    expect(pager.push(20, 30)).toBe(0);
  });

  it('starts accumulation over when the direction changes', () => {
    const pager = createWheelPager();
    expect(pager.push(30, 0)).toBe(0);
    expect(pager.push(-10, 10)).toBe(0);
    expect(pager.push(-29, 20)).toBe(0);
    expect(pager.push(-1, 30)).toBe(-1);
  });

  it('ignores input during cooldown without accumulating it', () => {
    const pager = createWheelPager({ cooldownMs: 250, threshold: 40 });
    expect(pager.push(100, 0)).toBe(1);
    expect(pager.push(100, 50)).toBe(0);
    expect(pager.push(30, 100)).toBe(0);
    expect(pager.push(100, 249)).toBe(0);
    expect(pager.push(30, 260)).toBe(0);
    expect(pager.push(10, 270)).toBe(1);
  });
});

describe('normalizeWheelDelta', () => {
  it('converts line and page deltas to pixels', () => {
    expect(normalizeWheelDelta(100, 0)).toBe(100);
    expect(normalizeWheelDelta(3, 1)).toBe(48);
    expect(normalizeWheelDelta(1, 2)).toBe(40);
    expect(normalizeWheelDelta(-3, 1)).toBe(-48);
  });
});
