use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Condvar, Mutex};
use std::thread;
use std::time::Duration;

use crate::error::AppError;

/// 파일을 조각내어 읽고 처리할 때 한 번에 쓰는 크기.
pub const CHUNK_SIZE: usize = 64 * 1024;

/// 논리 CPU 코어 수만큼 작업자를 쓴다. 코어 수를 알 수 없으면 1개를 쓴다.
pub fn worker_count() -> usize {
    thread::available_parallelism()
        .map(|value| value.get())
        .unwrap_or(1)
        .max(1)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunStatus {
    Completed,
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorkerAction {
    Continue,
    Stop,
}

struct Gate {
    available: Mutex<usize>,
    changed: Condvar,
}

impl Gate {
    fn new(permits: usize) -> Self {
        Self {
            available: Mutex::new(permits.max(1)),
            changed: Condvar::new(),
        }
    }

    fn acquire(&self, cancel: &AtomicBool, abort: &AtomicBool) -> bool {
        let mut available = match self.available.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        loop {
            if cancel.load(Ordering::SeqCst) || abort.load(Ordering::SeqCst) {
                return false;
            }
            if *available > 0 {
                *available -= 1;
                return true;
            }
            let (guard, _) = match self
                .changed
                .wait_timeout(available, Duration::from_millis(20))
            {
                Ok(result) => result,
                Err(poisoned) => poisoned.into_inner(),
            };
            available = guard;
        }
    }

    fn release(&self) {
        let mut available = match self.available.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        *available += 1;
        self.changed.notify_one();
    }

    fn wake_all(&self) {
        self.changed.notify_all();
    }
}

enum Message<R> {
    Done { index: usize, value: R },
    Cancelled,
    Failed(AppError),
}

#[allow(clippy::too_many_arguments)]
fn run<T, R, S, I, W, C>(
    jobs: &[T],
    cancel: &AtomicBool,
    max_in_flight: usize,
    ordered: bool,
    init: I,
    work: W,
    mut on_result: C,
) -> Result<RunStatus, AppError>
where
    T: Sync,
    R: Send,
    I: Fn() -> S + Sync,
    W: Fn(&mut S, usize, &T) -> Result<Option<R>, AppError> + Sync,
    C: FnMut(usize, R) -> Result<WorkerAction, AppError>,
{
    if jobs.is_empty() {
        return Ok(RunStatus::Completed);
    }

    let thread_count = worker_count().min(jobs.len()).max(1);
    let gate = Gate::new(max_in_flight.max(1));
    let cursor = AtomicUsize::new(0);
    let abort = AtomicBool::new(false);
    let (sender, receiver) = mpsc::channel::<Message<R>>();
    let mut cancelled = false;
    let mut failure: Option<AppError> = None;

    thread::scope(|scope| {
        for _ in 0..thread_count {
            let sender = sender.clone();
            let gate = &gate;
            let cursor = &cursor;
            let abort = &abort;
            let init = &init;
            let work = &work;
            scope.spawn(move || {
                let mut state = init();
                loop {
                    if !gate.acquire(cancel, abort) {
                        break;
                    }
                    if cancel.load(Ordering::SeqCst) || abort.load(Ordering::SeqCst) {
                        gate.release();
                        break;
                    }
                    let index = cursor.fetch_add(1, Ordering::SeqCst);
                    if index >= jobs.len() {
                        gate.release();
                        break;
                    }
                    match work(&mut state, index, &jobs[index]) {
                        Ok(Some(value)) => {
                            if sender.send(Message::Done { index, value }).is_err() {
                                break;
                            }
                        }
                        Ok(None) => {
                            let _ = sender.send(Message::Cancelled);
                            break;
                        }
                        Err(error) => {
                            abort.store(true, Ordering::SeqCst);
                            let _ = sender.send(Message::Failed(error));
                            break;
                        }
                    }
                }
            });
        }

        let mut next_expected = 0usize;
        let mut delivered = 0usize;
        let mut pending: BTreeMap<usize, R> = BTreeMap::new();
        'receive: loop {
            if cancel.load(Ordering::SeqCst) {
                cancelled = true;
                break;
            }
            if ordered && next_expected >= jobs.len() {
                break;
            }
            if !ordered && delivered >= jobs.len() {
                break;
            }
            match receiver.recv_timeout(Duration::from_millis(20)) {
                Ok(Message::Done { index, value }) => {
                    if ordered {
                        pending.insert(index, value);
                        while let Some(value) = pending.remove(&next_expected) {
                            match on_result(next_expected, value) {
                                Ok(WorkerAction::Continue) => {
                                    gate.release();
                                    next_expected += 1;
                                    delivered += 1;
                                    if cancel.load(Ordering::SeqCst) {
                                        cancelled = true;
                                        break 'receive;
                                    }
                                }
                                Ok(WorkerAction::Stop) => {
                                    cancelled = true;
                                    break 'receive;
                                }
                                Err(error) => {
                                    failure = Some(error);
                                    break 'receive;
                                }
                            }
                        }
                    } else {
                        match on_result(index, value) {
                            Ok(WorkerAction::Continue) => {
                                gate.release();
                                delivered += 1;
                                if cancel.load(Ordering::SeqCst) {
                                    cancelled = true;
                                    break;
                                }
                            }
                            Ok(WorkerAction::Stop) => {
                                cancelled = true;
                                break;
                            }
                            Err(error) => {
                                failure = Some(error);
                                break;
                            }
                        }
                    }
                }
                Ok(Message::Cancelled) => {
                    cancelled = true;
                    break;
                }
                Ok(Message::Failed(error)) => {
                    failure = Some(error);
                    break;
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => {
                    if cancel.load(Ordering::SeqCst) {
                        cancelled = true;
                    }
                    break;
                }
            }
        }
        abort.store(true, Ordering::SeqCst);
        gate.wake_all();
    });

    if let Some(error) = failure {
        return Err(error);
    }
    if cancelled {
        Ok(RunStatus::Cancelled)
    } else {
        Ok(RunStatus::Completed)
    }
}

/// 작업을 논리 CPU 코어 수만큼의 작업자로 동시에 실행하고 결과를 작업 번호 순서대로 돌려준다.
/// 진행/대기 중인 작업 수는 `max_in_flight`를 넘지 않아 동시에 유지하는 버퍼가 제한된다.
pub fn run_ordered<T, R, S, I, W, C>(
    jobs: &[T],
    cancel: &AtomicBool,
    max_in_flight: usize,
    init: I,
    work: W,
    on_result: C,
) -> Result<RunStatus, AppError>
where
    T: Sync,
    R: Send,
    I: Fn() -> S + Sync,
    W: Fn(&mut S, usize, &T) -> Result<Option<R>, AppError> + Sync,
    C: FnMut(usize, R) -> Result<WorkerAction, AppError>,
{
    run(jobs, cancel, max_in_flight, true, init, work, on_result)
}

/// 서로 독립적인 작업(예: ZIP 항목 풀기)을 여러 작업자로 동시에 실행하고 끝나는 순서대로 돌려준다.
pub fn run_parallel<T, R, S, I, W, C>(
    jobs: &[T],
    cancel: &AtomicBool,
    max_in_flight: usize,
    init: I,
    work: W,
    on_result: C,
) -> Result<RunStatus, AppError>
where
    T: Sync,
    R: Send,
    I: Fn() -> S + Sync,
    W: Fn(&mut S, usize, &T) -> Result<Option<R>, AppError> + Sync,
    C: FnMut(usize, R) -> Result<WorkerAction, AppError>,
{
    run(jobs, cancel, max_in_flight, false, init, work, on_result)
}
