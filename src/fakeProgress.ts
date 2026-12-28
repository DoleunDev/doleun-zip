import type { ProgressMetrics, RemainingTimeState } from './contract';
import {
  MAX_REMAINING_SECONDS,
  REMAINING_CALCULATION_WINDOW_MS,
  REMAINING_RATE_WINDOW_MS,
} from './progress';

/**
 * 가짜 백엔드가 실제 백엔드와 같은 진행 데이터 계약(용량·진행 시간·속도·남은 시간)을
 * 내보내도록 시간과 처리량을 추적한다.
 */
export class FakeProgressTracker {
  private totalBytes: number;
  private readonly startedAt: number;
  private pausedAt: number | null = null;
  private pausedTotalMs = 0;
  private processedBytes = 0;
  private samples: Array<{ elapsedMs: number; processedBytes: number }> = [];

  constructor(totalBytes: number, startedAt: number) {
    this.totalBytes = Math.max(0, Math.floor(totalBytes));
    this.startedAt = startedAt;
  }

  private activeElapsedMs(now: number): number {
    const effective = this.pausedAt ?? now;
    return Math.max(0, effective - this.startedAt - this.pausedTotalMs);
  }

  setTotalBytes(totalBytes: number) {
    this.totalBytes = Math.max(0, Math.floor(totalBytes));
  }

  pause(now: number) {
    if (this.pausedAt === null) this.pausedAt = now;
  }

  resume(now: number) {
    if (this.pausedAt === null) return;
    this.pausedTotalMs += Math.max(0, now - this.pausedAt);
    this.pausedAt = null;
  }

  snapshot(processedBytes: number, now: number): ProgressMetrics {
    const elapsedMs = Math.floor(this.activeElapsedMs(now));
    let processed = Math.max(this.processedBytes, Math.floor(processedBytes));
    if (this.totalBytes > 0) processed = Math.min(this.totalBytes, processed);
    this.processedBytes = processed;

    const last = this.samples[this.samples.length - 1];
    if (last && last.elapsedMs === elapsedMs) {
      last.processedBytes = processed;
    } else {
      this.samples.push({ elapsedMs, processedBytes: processed });
    }
    const windowStart = elapsedMs - REMAINING_RATE_WINDOW_MS;
    while (this.samples.length >= 2 && this.samples[1].elapsedMs <= windowStart) {
      this.samples.shift();
    }
    const first = this.samples[0];
    const end = this.samples[this.samples.length - 1];
    const spanMs = end.elapsedMs - first.elapsedMs;
    const speed =
      spanMs > 0 ? ((end.processedBytes - first.processedBytes) / spanMs) * 1000 : 0;

    const remainingBytes = Math.max(0, this.totalBytes - processed);
    let remainingState: RemainingTimeState;
    let remainingSeconds: number | null;
    if (this.totalBytes === 0) {
      remainingState = 'unavailable';
      remainingSeconds = null;
    } else if (elapsedMs < REMAINING_CALCULATION_WINDOW_MS) {
      remainingState = 'calculating';
      remainingSeconds = null;
    } else if (remainingBytes === 0) {
      remainingState = 'ready';
      remainingSeconds = 0;
    } else if (speed <= 0) {
      remainingState = 'unavailable';
      remainingSeconds = null;
    } else {
      const seconds = Math.ceil(remainingBytes / speed);
      remainingState = 'ready';
      remainingSeconds = Math.min(MAX_REMAINING_SECONDS, Math.max(1, seconds));
    }

    return {
      processedBytes: processed,
      totalBytes: this.totalBytes,
      elapsedMs,
      speedBytesPerSecond: Math.round(Math.max(0, speed)),
      remainingSeconds,
      remainingState,
    };
  }
}

/** 처리 구간을 일정한 조각으로 나눠 진행 알림을 내보낸다. 취소되면 true를 돌려준다. */
export async function advanceFakeProgress(
  startProcessed: number,
  endProcessed: number,
  delayMs: number,
  waitChunk: (ms: number) => Promise<boolean>,
  onProcessed: (processedBytes: number) => void,
): Promise<boolean> {
  if (delayMs <= 0) return false;
  const step = Math.min(100, delayMs);
  let elapsed = 0;
  while (elapsed < delayMs) {
    const chunk = Math.min(step, delayMs - elapsed);
    const wasCancelled = await waitChunk(chunk);
    elapsed += chunk;
    if (wasCancelled) return true;
    const fraction = elapsed / delayMs;
    onProcessed(Math.floor(startProcessed + (endProcessed - startProcessed) * fraction));
  }
  return false;
}

/** 사용자 답을 기다리는 동안 진행 시계를 멈춘다. */
export async function pauseWhileWaiting<T>(
  tracker: FakeProgressTracker,
  wait: () => Promise<T>,
): Promise<T> {
  tracker.pause(Date.now());
  try {
    return await wait();
  } finally {
    tracker.resume(Date.now());
  }
}
