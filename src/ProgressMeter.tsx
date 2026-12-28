import type { CreateProgress, ExtractProgress } from './contract';
import {
  formatElapsed,
  formatRemaining,
  formatSpeed,
  progressRatio,
  progressSizeText,
} from './progress';

interface ProgressMeterProps {
  progress: ExtractProgress | CreateProgress | null;
  barLabel: string;
}

export function ProgressMeter({ progress, barLabel }: ProgressMeterProps) {
  if (!progress) {
    return <p className="progress-count">준비 중…</p>;
  }
  const ratio = progressRatio(progress.processedBytes, progress.totalBytes);
  const remaining = formatRemaining(progress.remainingState, progress.remainingSeconds);
  return (
    <>
      <p className="progress-count">
        {progressSizeText(progress.processedBytes, progress.totalBytes)}
      </p>
      <div
        className="progress-bar"
        role="progressbar"
        aria-label={barLabel}
        aria-valuemin={0}
        aria-valuemax={progress.totalBytes}
        aria-valuenow={progress.processedBytes}
      >
        <span style={{ transform: `scaleX(${ratio})` }} />
      </div>
      <div className="progress-stats">
        <span>진행 시간 {formatElapsed(progress.elapsedMs)}</span>
        {remaining !== null && <span>남은 시간 {remaining}</span>}
        <span>처리 속도 {formatSpeed(progress.speedBytesPerSecond)}</span>
      </div>
      {progress.currentEntry && <p className="progress-entry">{progress.currentEntry}</p>}
    </>
  );
}
