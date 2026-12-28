export const WHEEL_THRESHOLD = 40;
export const WHEEL_COOLDOWN_MS = 250;

export interface WheelPagerOptions {
  threshold?: number;
  cooldownMs?: number;
}

export interface WheelPager {
  /** 아래로 굴리면 1(다음), 위로 굴리면 -1(이전), 아직 넘길 때가 아니면 0. */
  push(deltaY: number, now: number): -1 | 0 | 1;
  reset(): void;
}

/** 줄·페이지 단위 휠 델타를 픽셀 기준으로 환산한다. */
export function normalizeWheelDelta(deltaY: number, deltaMode: number): number {
  if (deltaMode === 1) return deltaY * 16;
  if (deltaMode === 2) return deltaY * 40;
  return deltaY;
}

export function createWheelPager({
  threshold = WHEEL_THRESHOLD,
  cooldownMs = WHEEL_COOLDOWN_MS,
}: WheelPagerOptions = {}): WheelPager {
  let accumulated = 0;
  let cooldownUntil = Number.NEGATIVE_INFINITY;
  return {
    push(deltaY, now) {
      if (!Number.isFinite(deltaY) || deltaY === 0) return 0;
      if (now < cooldownUntil) return 0;
      if (accumulated !== 0 && Math.sign(accumulated) !== Math.sign(deltaY)) {
        accumulated = 0;
      }
      accumulated += deltaY;
      if (Math.abs(accumulated) < threshold) return 0;
      const direction = accumulated > 0 ? 1 : -1;
      accumulated = 0;
      cooldownUntil = now + cooldownMs;
      return direction;
    },
    reset() {
      accumulated = 0;
      cooldownUntil = Number.NEGATIVE_INFINITY;
    },
  };
}
