import { useEffect, useRef, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import {
  ArchiveError,
  type AppSettings,
  type ConflictAction,
  type ConflictPrompt,
  type ExtractProgress,
  type ExtractResult,
  type Gateway,
  type LaunchRequest,
} from './contract';
import {
  defaultExtractDestination,
  extractHereDestination,
} from './format';
import { Icon } from './Icon';

interface ProgressWindowProps {
  gateway: Gateway;
  request: LaunchRequest;
  initialSettings: AppSettings;
}

function createJobId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function progressScale(completed: number, total: number): string {
  return `scaleX(${total > 0 ? completed / total : 0})`;
}

function errorMessage(caught: unknown, fallback: string): string {
  return caught instanceof Error ? caught.message : fallback;
}

function isPasswordError(caught: unknown): caught is ArchiveError {
  return (
    caught instanceof ArchiveError &&
    (caught.code === 'password_required' || caught.code === 'wrong_password')
  );
}

export function ProgressWindow({ gateway, request, initialSettings }: ProgressWindowProps) {
  const settings = initialSettings;
  const archivePath = request.paths[0] ?? '';
  const destination =
    request.action === 'extract_here'
      ? extractHereDestination(archivePath)
      : defaultExtractDestination(archivePath);
  const isEach = request.action === 'extract_each';
  const progressTitle = isEach ? '파일명 폴더에 풀기 중' : '풀기 진행 중';
  const progressBarLabel = isEach ? '파일명 폴더에 풀기 진행률' : '풀기 진행률';
  const progressSectionLabel = isEach ? '파일명 폴더에 풀기 진행' : '풀기 진행';
  const resultSectionLabel = isEach ? '파일명 폴더에 풀기 결과' : '풀기 결과';

  const [phase, setPhase] = useState<'running' | 'result'>('running');
  const [progress, setProgress] = useState<ExtractProgress | null>(null);
  const [result, setResult] = useState<ExtractResult | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [conflictPrompt, setConflictPrompt] = useState<ConflictPrompt | null>(null);
  const [applyToAll, setApplyToAll] = useState(false);
  const [resolvingConflict, setResolvingConflict] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [passwordInput, setPasswordInput] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [revealError, setRevealError] = useState<string | null>(null);

  const activeJobIdRef = useRef<string | null>(null);
  const startedRef = useRef(false);
  const closeHandlerRef = useRef<() => void | Promise<void>>(() => undefined);

  async function closeWindow() {
    try {
      await gateway.closeProgressWindow();
    } catch {
      // 창이 이미 닫혔거나 닫지 못해도 작업 결과는 그대로 둔다.
    }
  }

  async function cancelAndClose() {
    const jobId = activeJobIdRef.current;
    if (jobId !== null) {
      try {
        await gateway.cancelExtract(jobId);
      } catch {
        // 취소 요청이 실패해도 창은 닫는다.
      }
    }
    await closeWindow();
  }

  async function runExtraction(password: string | null) {
    if (archivePath.length === 0) {
      setResult({
        destination,
        extractedCount: 0,
        status: 'failed',
        error: { code: 'io_error', message: '풀 압축 파일 경로가 없습니다.' },
      });
      setPhase('result');
      return;
    }
    const jobId = createJobId();
    activeJobIdRef.current = jobId;
    setPhase('running');
    setResult(null);
    setRevealError(null);
    setCancelling(false);
    setConflictPrompt(null);
    setApplyToAll(false);
    setResolvingConflict(false);
    setProgress({ jobId, completed: 0, total: 0, currentEntry: null });
    try {
      const outcome = await gateway.extractArchive(
        {
          jobId,
          archivePath,
          destination,
          entries: null,
          password,
        },
        (update) => {
          if (update.jobId === jobId) setProgress(update);
        },
        (prompt) => {
          setApplyToAll(false);
          setResolvingConflict(false);
          setConflictPrompt(prompt);
        },
      );
      setConflictPrompt(null);
      activeJobIdRef.current = null;
      if (outcome.status === 'completed') {
        if (settings.completionAction === 'open_folder') {
          try {
            await gateway.revealFolder(outcome.destination);
          } catch (caught) {
            setResult({
              ...outcome,
              status: 'failed',
              error: {
                code: 'unknown',
                message: errorMessage(caught, '폴더를 열지 못했습니다.'),
              },
            });
            setPhase('result');
            return;
          }
          await closeWindow();
          return;
        }
        if (settings.completionAction === 'close_silently') {
          await closeWindow();
          return;
        }
      }
      setResult(outcome);
      setPhase('result');
    } catch (caught) {
      setConflictPrompt(null);
      activeJobIdRef.current = null;
      if (isPasswordError(caught)) {
        setPasswordInput('');
        setPasswordError(errorMessage(caught, '비밀번호를 입력해 주세요.'));
        setPasswordOpen(true);
        return;
      }
      setResult({
        destination,
        extractedCount: 0,
        status: 'failed',
        error: {
          code: caught instanceof ArchiveError ? caught.code : 'unknown',
          message: errorMessage(caught, '풀지 못했습니다.'),
        },
      });
      setPhase('result');
    }
  }

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    void runExtraction(null);
    // 처음 열릴 때 한 번만 시작한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  closeHandlerRef.current = () => cancelAndClose();

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      void closeHandlerRef.current();
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    gateway
      .onWindowCloseRequested(() => closeHandlerRef.current())
      .then((off) => {
        if (cancelled) off();
        else unlisten = off;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [gateway]);

  async function handleCancel() {
    const jobId = activeJobIdRef.current;
    if (jobId === null || cancelling) return;
    setCancelling(true);
    try {
      await gateway.cancelExtract(jobId);
    } catch {
      setCancelling(false);
    }
  }

  async function handleResolveConflict(action: ConflictAction) {
    const jobId = activeJobIdRef.current;
    if (jobId === null || !conflictPrompt || resolvingConflict) return;
    const prompt = conflictPrompt;
    const applyAll = applyToAll;
    setResolvingConflict(true);
    setConflictPrompt(null);
    setApplyToAll(false);
    try {
      await gateway.resolveConflict(jobId, { action, applyAll });
      setResolvingConflict(false);
    } catch {
      setResolvingConflict(false);
      setConflictPrompt((current) => current ?? prompt);
    }
  }

  function handlePasswordSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (passwordInput.length === 0) {
      setPasswordError('비밀번호를 입력해 주세요.');
      return;
    }
    const password = passwordInput;
    setPasswordOpen(false);
    setPasswordInput('');
    setPasswordError(null);
    void runExtraction(password);
  }

  async function handleReveal() {
    if (!result) return;
    try {
      await gateway.revealFolder(result.destination);
    } catch (caught) {
      setRevealError(errorMessage(caught, '폴더를 열지 못했습니다.'));
    }
  }

  const resultTitle =
    result?.status === 'completed'
      ? isEach
        ? '파일명 폴더에 풀기 완료'
        : '풀기 완료'
      : isEach
        ? '파일명 폴더에 풀기 결과'
        : '풀기 중단됨';

  return (
    <div className="progress-window">
      <main className="progress-window-body">
        {phase === 'running' ? (
          <section className="status-card" aria-label={progressSectionLabel}>
            <h1>{progressTitle}</h1>
            <p className="progress-count">
              {progress ? `${progress.completed} / ${progress.total}` : '준비 중…'}
            </p>
            {progress && (
              <div
                className="progress-bar"
                role="progressbar"
                aria-label={progressBarLabel}
                aria-valuemin={0}
                aria-valuemax={progress.total}
                aria-valuenow={progress.completed}
              >
                <span style={{ transform: progressScale(progress.completed, progress.total) }} />
              </div>
            )}
            {progress?.currentEntry && <p className="progress-entry">{progress.currentEntry}</p>}
            <button
              type="button"
              className="secondary-button"
              onClick={() => void handleCancel()}
              disabled={cancelling}
            >
              {cancelling ? '취소 중…' : '취소'}
            </button>
          </section>
        ) : result !== null ? (
          <section className="status-card" aria-label={resultSectionLabel}>
            <h1>{resultTitle}</h1>
            {result.status === 'completed' ? (
              <p>{result.extractedCount}개 항목을 풀었습니다.</p>
            ) : result.status === 'cancelled' ? (
              <p>중단됨: 이미 {result.extractedCount}개 풀림</p>
            ) : (
              <p>풀기를 완료하지 못했습니다.</p>
            )}
            {result.status === 'failed' && result.error && (
              <p className="completion-error" role="alert">
                {result.error.message}
              </p>
            )}
            {revealError !== null && (
              <p className="completion-error" role="alert">
                {revealError}
              </p>
            )}
            <p className="completion-destination">위치: {result.destination}</p>
            <div className="status-actions">
              <button type="button" className="primary-button" onClick={() => void handleReveal()}>
                <Icon icon={FolderOpen} />
                폴더 열기
              </button>
              <button type="button" className="secondary-button" onClick={() => void closeWindow()}>
                닫기
              </button>
            </div>
          </section>
        ) : null}
      </main>

      {passwordOpen && (
        <div className="dialog-backdrop">
          <section
            className="conflict-dialog password-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="progress-password-title"
          >
            <h1 id="progress-password-title">비밀번호가 필요합니다</h1>
            <p>비밀번호로 보호된 압축 파일입니다. 비밀번호를 입력해 주세요.</p>
            <form className="password-form" onSubmit={handlePasswordSubmit}>
              <label className="password-label" htmlFor="progress-password-input">
                비밀번호
              </label>
              <input
                id="progress-password-input"
                className="password-input"
                type="password"
                value={passwordInput}
                onChange={(event) => setPasswordInput(event.target.value)}
                autoComplete="off"
                autoFocus
              />
              {passwordError !== null && (
                <p className="password-error" role="alert">
                  {passwordError}
                </p>
              )}
              <div className="dialog-actions">
                <button type="button" className="secondary-button" onClick={() => void closeWindow()}>
                  취소
                </button>
                <button type="submit" className="primary-button">
                  확인
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {conflictPrompt !== null && (
        <div className="dialog-backdrop">
          <section
            className="conflict-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="progress-conflict-title"
          >
            <h1 id="progress-conflict-title">같은 이름의 파일이 있습니다</h1>
            <p>이미 같은 이름의 항목이 있습니다. 어떻게 처리할지 선택해 주세요.</p>
            <p className="conflict-name">{conflictPrompt.conflicts[0]}</p>
            {conflictPrompt.conflicts.length > 1 && (
              <p className="conflict-remaining">
                남은 충돌 {conflictPrompt.conflicts.length - 1}개
              </p>
            )}
            {conflictPrompt.conflicts.length > 1 && (
              <label className="conflict-apply-all">
                <input
                  type="checkbox"
                  checked={applyToAll}
                  onChange={(event) => setApplyToAll(event.target.checked)}
                  disabled={resolvingConflict}
                />
                모두 적용
              </label>
            )}
            <div className="dialog-actions">
              <button
                type="button"
                className="primary-button"
                onClick={() => void handleResolveConflict('overwrite')}
                disabled={resolvingConflict}
              >
                덮어쓰기
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() => void handleResolveConflict('skip')}
                disabled={resolvingConflict}
              >
                건너뛰기
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() => void handleResolveConflict('rename')}
                disabled={resolvingConflict}
              >
                이름 바꿔 저장
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
