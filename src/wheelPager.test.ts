import { describe, expect, it } from 'vitest';
import { createWheelPager, normalizeWheelDelta } from './wheelPager';

describe('createWheelPager', () => {
  it('한 번의 큰 휠 입력은 한 페이지씩만 넘긴다', () => {
    const pager = createWheelPager();
    expect(pager.push(100, 0)).toBe(1);
    expect(pager.push(-100, 1000)).toBe(-1);
  });

  it('작은 델타는 임계값까지 누적한 뒤 한 번만 넘긴다', () => {
    const pager = createWheelPager();
    expect(pager.push(20, 0)).toBe(0);
    expect(pager.push(19, 10)).toBe(0);
    expect(pager.push(1, 20)).toBe(1);
    expect(pager.push(20, 30)).toBe(0);
  });

  it('방향이 바뀌면 반대 방향 누적을 새로 시작한다', () => {
    const pager = createWheelPager();
    expect(pager.push(30, 0)).toBe(0);
    expect(pager.push(-10, 10)).toBe(0);
    expect(pager.push(-29, 20)).toBe(0);
    expect(pager.push(-1, 30)).toBe(-1);
  });

  it('쿨타임 안의 추가 입력은 무시하고 누적하지도 않는다', () => {
    const pager = createWheelPager({ cooldownMs: 250, threshold: 40 });
    expect(pager.push(100, 0)).toBe(1);
    expect(pager.push(100, 50)).toBe(0);
    expect(pager.push(30, 100)).toBe(0);
    expect(pager.push(100, 249)).toBe(0);
    expect(pager.push(30, 260)).toBe(0);
    expect(pager.push(10, 270)).toBe(1);
  });

  it('reset은 누적과 쿨타임을 모두 비운다', () => {
    const pager = createWheelPager();
    expect(pager.push(30, 0)).toBe(0);
    pager.reset();
    expect(pager.push(30, 10)).toBe(0);
    expect(pager.push(100, 20)).toBe(1);
    pager.reset();
    expect(pager.push(100, 21)).toBe(1);
  });
});

describe('normalizeWheelDelta', () => {
  it('줄·페이지 단위 델타를 픽셀 기준으로 환산한다', () => {
    expect(normalizeWheelDelta(100, 0)).toBe(100);
    expect(normalizeWheelDelta(3, 1)).toBe(48);
    expect(normalizeWheelDelta(1, 2)).toBe(40);
    expect(normalizeWheelDelta(-3, 1)).toBe(-48);
  });
});
