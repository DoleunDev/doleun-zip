use std::collections::VecDeque;
use std::time::Duration;

use serde::Serialize;

/// 남은 시간을 표시할 수 있는 기준 시간. 이 시간 전에는 계산 중 상태로 둔다.
pub const REMAINING_CALCULATION_WINDOW: Duration = Duration::from_millis(2_500);
const RATE_WINDOW: Duration = Duration::from_secs(3);
const EMIT_INTERVAL: Duration = Duration::from_millis(200);
const MAX_REMAINING_SECONDS: u64 = 24 * 60 * 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RemainingState {
    Calculating,
    Ready,
    Unavailable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressMetrics {
    pub processed_bytes: u64,
    pub total_bytes: u64,
    pub elapsed_ms: u64,
    pub speed_bytes_per_second: u64,
    pub remaining_seconds: Option<u64>,
    pub remaining_state: RemainingState,
}

/// 작업 시간만 세는 시계. 사용자의 답을 기다리는 동안 `pause`해 두면 그 시간이 빠진다.
#[derive(Debug, Clone)]
pub struct ProgressClock {
    paused: bool,
    paused_at: Duration,
    paused_total: Duration,
}

impl ProgressClock {
    pub fn new() -> Self {
        Self {
            paused: false,
            paused_at: Duration::ZERO,
            paused_total: Duration::ZERO,
        }
    }

    pub fn elapsed(&self, now: Duration) -> Duration {
        let effective = if self.paused { self.paused_at } else { now };
        effective.saturating_sub(self.paused_total)
    }

    pub fn pause(&mut self, now: Duration) {
        if self.paused {
            return;
        }
        self.paused = true;
        self.paused_at = now;
    }

    pub fn resume(&mut self, now: Duration) {
        if !self.paused {
            return;
        }
        self.paused_total += now.saturating_sub(self.paused_at);
        self.paused = false;
    }
}

impl Default for ProgressClock {
    fn default() -> Self {
        Self::new()
    }
}

/// 최근 구간의 처리량으로 처리 속도와 남은 시간을 계산한다.
#[derive(Debug, Clone)]
pub struct EtaTracker {
    total_bytes: u64,
    processed_bytes: u64,
    last_elapsed: Duration,
    samples: VecDeque<(Duration, u64)>,
}

impl EtaTracker {
    pub fn new(total_bytes: u64) -> Self {
        Self {
            total_bytes,
            processed_bytes: 0,
            last_elapsed: Duration::ZERO,
            samples: VecDeque::new(),
        }
    }

    pub fn update(&mut self, processed_bytes: u64, elapsed: Duration) -> ProgressMetrics {
        let elapsed = elapsed.max(self.last_elapsed);
        self.last_elapsed = elapsed;
        let processed = processed_bytes.max(self.processed_bytes);
        self.processed_bytes = processed;

        if let Some(back) = self.samples.back_mut() {
            if back.0 == elapsed {
                back.1 = processed;
            } else {
                self.samples.push_back((elapsed, processed));
            }
        } else {
            self.samples.push_back((elapsed, processed));
        }

        let window_start = elapsed.saturating_sub(RATE_WINDOW);
        while self.samples.len() >= 2 {
            let second_time = self
                .samples
                .get(1)
                .map(|(time, _)| *time)
                .unwrap_or(elapsed);
            if second_time <= window_start {
                self.samples.pop_front();
            } else {
                break;
            }
        }

        let rate = match (self.samples.front(), self.samples.back()) {
            (Some((start_time, start_bytes)), Some((end_time, end_bytes)))
                if end_time > start_time =>
            {
                end_bytes.saturating_sub(*start_bytes) as f64
                    / end_time.saturating_sub(*start_time).as_secs_f64()
            }
            _ => 0.0,
        };

        let remaining_bytes = self.total_bytes.saturating_sub(processed);
        let (remaining_state, remaining_seconds) = if self.total_bytes == 0 {
            (RemainingState::Unavailable, None)
        } else if elapsed < REMAINING_CALCULATION_WINDOW {
            (RemainingState::Calculating, None)
        } else if processed > self.total_bytes {
            // 알려진 크기 합보다 많이 처리됐다면 크기를 모르는 항목이 섞인 것이다.
            (RemainingState::Unavailable, None)
        } else if remaining_bytes == 0 {
            (RemainingState::Ready, Some(0))
        } else if rate <= 0.0 {
            (RemainingState::Unavailable, None)
        } else {
            let seconds = (remaining_bytes as f64 / rate).ceil();
            let seconds = if seconds.is_finite() && seconds >= 0.0 {
                (seconds.min(MAX_REMAINING_SECONDS as f64) as u64).max(1)
            } else {
                MAX_REMAINING_SECONDS
            };
            (RemainingState::Ready, Some(seconds))
        };

        ProgressMetrics {
            processed_bytes: processed,
            total_bytes: self.total_bytes,
            elapsed_ms: elapsed.as_millis().min(u64::MAX as u128) as u64,
            speed_bytes_per_second: rate.round().min(u64::MAX as f64) as u64,
            remaining_seconds,
            remaining_state,
        }
    }
}

/// 진행 알림을 200ms 간격으로 솎아 내고, 대기 시간은 시계에서 뺀다.
#[derive(Debug, Clone)]
pub struct ProgressSampler {
    clock: ProgressClock,
    tracker: EtaTracker,
    last_emit_elapsed: Option<Duration>,
}

impl ProgressSampler {
    pub fn new(total_bytes: u64) -> Self {
        Self::with_clock(total_bytes, ProgressClock::new())
    }

    pub fn with_clock(total_bytes: u64, clock: ProgressClock) -> Self {
        Self {
            clock,
            tracker: EtaTracker::new(total_bytes),
            last_emit_elapsed: None,
        }
    }

    pub fn pause(&mut self, now: Duration) {
        self.clock.pause(now);
    }

    pub fn resume(&mut self, now: Duration) {
        self.clock.resume(now);
    }

    pub fn emit_if_due(
        &mut self,
        processed_bytes: u64,
        now: Duration,
        force: bool,
    ) -> Option<ProgressMetrics> {
        let elapsed = self.clock.elapsed(now);
        let due = force
            || match self.last_emit_elapsed {
                None => true,
                Some(last) => elapsed >= last + EMIT_INTERVAL,
            };
        if !due {
            return None;
        }
        self.last_emit_elapsed = Some(elapsed);
        Some(self.tracker.update(processed_bytes, elapsed))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clock_pauses_while_waiting_and_resumes() {
        let mut clock = ProgressClock::new();
        assert_eq!(
            clock.elapsed(Duration::from_secs(1)),
            Duration::from_secs(1)
        );
        clock.pause(Duration::from_secs(1));
        assert_eq!(
            clock.elapsed(Duration::from_secs(11)),
            Duration::from_secs(1)
        );
        clock.resume(Duration::from_secs(11));
        assert_eq!(
            clock.elapsed(Duration::from_secs(12)),
            Duration::from_secs(2)
        );
    }

    #[test]
    fn sampler_throttles_emits_and_excludes_paused_time() {
        let mut sampler = ProgressSampler::new(100);
        assert!(sampler.emit_if_due(0, Duration::ZERO, false).is_some());
        assert!(sampler
            .emit_if_due(10, Duration::from_millis(100), false)
            .is_none());
        assert!(sampler
            .emit_if_due(20, Duration::from_millis(200), false)
            .is_some());
        sampler.pause(Duration::from_millis(200));
        assert!(sampler
            .emit_if_due(30, Duration::from_millis(500), false)
            .is_none());
        sampler.resume(Duration::from_millis(500));
        assert!(sampler
            .emit_if_due(40, Duration::from_millis(600), false)
            .is_none());
        let emitted = sampler
            .emit_if_due(50, Duration::from_millis(700), false)
            .expect("active time reached the next emit interval");
        assert_eq!(emitted.elapsed_ms, 400);
    }

    #[test]
    fn reports_calculating_during_the_initial_window() {
        let mut tracker = EtaTracker::new(1_000);
        let start = tracker.update(0, Duration::ZERO);
        assert_eq!(start.remaining_state, RemainingState::Calculating);
        assert_eq!(start.remaining_seconds, None);
        let early = tracker.update(400, Duration::from_secs(2));
        assert_eq!(early.remaining_state, RemainingState::Calculating);
        assert_eq!(early.remaining_seconds, None);
        let ready = tracker.update(500, REMAINING_CALCULATION_WINDOW);
        assert_eq!(ready.remaining_state, RemainingState::Ready);
        assert!(ready.remaining_seconds.is_some());
    }

    #[test]
    fn constant_speed_gives_a_steady_decreasing_remaining_time() {
        let mut tracker = EtaTracker::new(1_000);
        tracker.update(0, Duration::ZERO);
        let three = tracker.update(300, Duration::from_secs(3));
        assert_eq!(three.speed_bytes_per_second, 100);
        assert_eq!(three.remaining_state, RemainingState::Ready);
        assert_eq!(three.remaining_seconds, Some(7));

        let four = tracker.update(400, Duration::from_secs(4));
        assert_eq!(four.remaining_seconds, Some(6));

        let five = tracker.update(500, Duration::from_secs(5));
        assert_eq!(five.remaining_seconds, Some(5));
    }

    #[test]
    fn recent_speed_changes_move_remaining_time_gradually() {
        let mut tracker = EtaTracker::new(20_000);
        tracker.update(0, Duration::ZERO);
        let mut remaining = Vec::new();
        let mut processed_f = 0.0f64;
        for step in 1..=120 {
            let elapsed_ms = step * 100;
            let seconds = elapsed_ms as f64 / 1000.0;
            let speed = if seconds <= 3.0 {
                200.0
            } else if seconds <= 6.0 {
                1_000.0
            } else {
                200.0
            };
            processed_f += speed * 0.1;
            let processed = processed_f as u64;
            let metrics = tracker.update(processed, Duration::from_millis(elapsed_ms));
            if Duration::from_millis(elapsed_ms) < REMAINING_CALCULATION_WINDOW {
                assert_eq!(metrics.remaining_state, RemainingState::Calculating);
                continue;
            }
            assert_eq!(metrics.remaining_state, RemainingState::Ready);
            remaining.push(metrics.remaining_seconds.unwrap());
        }
        let before_speedup = remaining[10]; // t=3.5s, still mostly the slow recent window
        let after_speedup = remaining[40]; // t=6.5s, fast window lowers remaining
        let after_slowdown = *remaining.last().unwrap(); // t=12s, slow window raises it again
        assert!(
            after_speedup < before_speedup,
            "remaining should shrink after speeding up: {remaining:?}"
        );
        assert!(
            after_slowdown > after_speedup,
            "remaining should grow after slowing down: {remaining:?}"
        );
        assert!(
            after_slowdown <= 150,
            "remaining should stay bounded: {remaining:?}"
        );
        for pair in remaining.windows(2) {
            let (before, after) = (pair[0] as f64, pair[1] as f64);
            assert!(
                after <= before * 1.5 + 1.0 && after >= before * 0.7 - 1.0,
                "remaining jumped too sharply: {remaining:?}"
            );
        }
    }

    #[test]
    fn very_slow_progress_stays_finite_and_capped() {
        let mut tracker = EtaTracker::new(100_000);
        tracker.update(0, Duration::ZERO);
        let mut last = None;
        for step in 1..=10 {
            let elapsed = Duration::from_millis(step * 500);
            let processed = step / 2;
            let metrics = tracker.update(processed, elapsed);
            if metrics.elapsed_ms >= REMAINING_CALCULATION_WINDOW.as_millis() as u64 {
                assert_eq!(metrics.remaining_state, RemainingState::Ready);
                let seconds = metrics.remaining_seconds.unwrap();
                assert!(seconds > 0);
                assert!(seconds <= MAX_REMAINING_SECONDS);
                last = Some(seconds);
            }
        }
        assert!(last.is_some());
    }

    #[test]
    fn stalled_progress_without_a_recent_speed_does_not_show_a_remaining_time() {
        let mut tracker = EtaTracker::new(1_000);
        tracker.update(0, Duration::ZERO);
        let metrics = tracker.update(0, Duration::from_secs(3));
        assert_eq!(metrics.remaining_state, RemainingState::Unavailable);
        assert_eq!(metrics.remaining_seconds, None);
    }

    #[test]
    fn zero_remaining_bytes_shows_zero_seconds_once_warmup_passed() {
        let mut tracker = EtaTracker::new(100);
        tracker.update(0, Duration::ZERO);
        let metrics = tracker.update(100, Duration::from_secs(3));
        assert_eq!(metrics.remaining_state, RemainingState::Ready);
        assert_eq!(metrics.remaining_seconds, Some(0));
        assert_eq!(metrics.processed_bytes, 100);
    }

    #[test]
    fn very_short_task_completes_while_still_calculating() {
        let mut tracker = EtaTracker::new(10);
        tracker.update(0, Duration::ZERO);
        let half = tracker.update(5, Duration::from_millis(100));
        assert_eq!(half.remaining_state, RemainingState::Calculating);
        let done = tracker.update(10, Duration::from_millis(200));
        assert_eq!(done.remaining_state, RemainingState::Calculating);
        assert_eq!(done.remaining_seconds, None);
        assert_eq!(done.processed_bytes, 10);
    }

    #[test]
    fn unknown_total_size_hides_remaining_time() {
        let mut tracker = EtaTracker::new(0);
        tracker.update(0, Duration::ZERO);
        let metrics = tracker.update(50, Duration::from_secs(3));
        assert_eq!(metrics.remaining_state, RemainingState::Unavailable);
        assert_eq!(metrics.remaining_seconds, None);
        assert_eq!(metrics.total_bytes, 0);
    }

    #[test]
    fn processed_bytes_exceeding_known_total_hides_remaining_time() {
        let mut tracker = EtaTracker::new(100);
        tracker.update(0, Duration::ZERO);
        let metrics = tracker.update(150, Duration::from_secs(3));
        assert_eq!(metrics.processed_bytes, 150);
        assert_eq!(metrics.total_bytes, 100);
        assert_eq!(metrics.remaining_state, RemainingState::Unavailable);
        assert_eq!(metrics.remaining_seconds, None);
    }

    #[test]
    fn processed_bytes_never_decrease() {
        let mut tracker = EtaTracker::new(1_000);
        tracker.update(0, Duration::ZERO);
        let first = tracker.update(300, Duration::from_secs(1));
        let second = tracker.update(200, Duration::from_secs(2));
        assert_eq!(first.processed_bytes, 300);
        assert_eq!(second.processed_bytes, 300);
    }
}
