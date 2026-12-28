import type { ExtractProgress, ProgressMetrics, RemainingTimeState } from './contract';
import { formatSize } from './format';

/** 남은 시간을 표시할 수 있는 기준 시간. 실제 백엔드 계산 단위와 같은 값이다. */
export const REMAINING_CALCULATION_WINDOW_MS = 2500;
export const REMAINING_RATE_WINDOW_MS = 3000;
export const MAX_REMAINING_SECONDS = 24 * 60 * 60;

export function initialProgress(jobId: string): ExtractProgress {
  return {
    jobId,
    completed: 0,
    total: 0,
    currentEntry: null,
    ...emptyProgressMetrics(),
  };
}

export function emptyProgressMetrics(): ProgressMetrics {
  return {
    processedBytes: 0,
    totalBytes: 0,
    elapsedMs: 0,
    speedBytesPerSecond: 0,
    remainingSeconds: null,
    remainingState: 'unavailable',
  };
}

export function progressRatio(processedBytes: number, totalBytes: number): number {
  if (!(totalBytes > 0) || !(processedBytes > 0)) return 0;
  return Math.min(1, processedBytes / totalBytes);
}

export function progressPercentage(processedBytes: number, totalBytes: number): number {
  return Math.round(progressRatio(processedBytes, totalBytes) * 100);
}

export function formatElapsed(elapsedMs: number): string {
  const totalSeconds = Number.isFinite(elapsedMs) ? Math.max(0, Math.floor(elapsedMs / 1000)) : 0;
  const seconds = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const hours = Math.floor(totalSeconds / 3600);
  const pad = (value: number) => String(value).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

export function formatSpeed(bytesPerSecond: number): string {
  const safe = Number.isFinite(bytesPerSecond) && bytesPerSecond > 0 ? bytesPerSecond : 0;
  return `${formatSize(safe)}/초`;
}

export function formatRemaining(
  state: RemainingTimeState,
  remainingSeconds: number | null,
): string | null {
  if (state === 'unavailable') return null;
  if (state === 'calculating' || remainingSeconds === null) return '계산 중…';
  const seconds = Number.isFinite(remainingSeconds)
    ? Math.max(0, Math.floor(remainingSeconds))
    : 0;
  if (seconds < 60) return `약 ${seconds}초 남음`;
  const roundedMinutes = Math.max(1, Math.round(seconds / 60));
  if (seconds < 3570) return `약 ${roundedMinutes}분 남음`;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.round((seconds % 3600) / 60);
  if (minutes >= 60) return `약 ${hours + 1}시간 남음`;
  return minutes > 0 ? `약 ${hours}시간 ${minutes}분 남음` : `약 ${hours}시간 남음`;
}

export function progressSizeText(processedBytes: number, totalBytes: number): string {
  return `${progressPercentage(processedBytes, totalBytes)}% · ${formatSize(processedBytes)} / ${formatSize(totalBytes)}`;
}
