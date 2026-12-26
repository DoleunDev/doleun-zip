import { useEffect, useRef, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import {
  ArchiveError,
  type AppSettings,
  type ConflictAction,
  type ConflictPrompt,
  type CreateProgress,
  type CreateResult,
  type ExtractProgress,
  type ExtractResult,
  type Gateway,
  type LaunchRequest,
} from './contract';
import { createJobId, errorMessage, isPasswordError, progressScale } from './extraction';
import {
  archiveDisplayName,
  defaultExtractDestination,
  extractHereDestination,
  joinPath,
} from './format';
import { Icon } from './Icon';
import {
  finalZipFileName,
  isInvalidZipFileName,
  revealTargetForOutput,
  zipDialogTargetForInfos,
  type ZipDialogTarget,
} from './zipTarget';

interface ProgressWindowProps {
  gateway: Gateway;
  request: LaunchRequest | null;
  initialSettings: AppSettings;
}

interface ProgressWindowRunnerProps {
  gateway: Gateway;
  request: LaunchRequest;
  settings: AppSettings;
}

function extractionLabels(action: LaunchRequest['action']) {
  const prefix = action === 'extract_each' ? '파일명 폴더에 풀기' : '풀기';
  const resultSectionLabel = `${prefix} 결과`;
  return {
    progressTitle: `${prefix} 진행 중`,
    progressBarLabel: `${prefix} 진행률`,
    progressSectionLabel: `${prefix} 진행`,
    resultSectionLabel,
    completedTitle: `${prefix} 완료`,
    stoppedTitle: action === 'extract_each' ? resultSectionLabel : '풀기 중단됨',
  };
}

function ProgressRequestError({ gateway }: { gateway: Gateway }) {
  async function closeWindow() {
    try {
      await gateway.closeProgressWindow();
    } catch {
      // 닫을 수 없어도 오류 안내는 그대로 둔다.
    }
  }

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      void closeWindow();
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [gateway]);

  return (
    <div className="progress-window">
      <main className="progress-window-body">
        <section className="status-card" aria-label="진행 창 오류">
          <h1>풀기 중단됨</h1>
          <p className="completion-error" role="alert">
            진행 창 요청을 읽지 못했습니다.
          </p>
          <div className="status-actions">
            <button type="button" className="secondary-button" onClick={() => void closeWindow()}>
              닫기
            </button>
          </div>
        </section>
      </main>
    </div>
  );
}

export function ProgressWindow(props: ProgressWindowProps) {
  if (props.request === null) {
    return <ProgressRequestError gateway={props.gateway} />;
  }
  if (props.request.action === 'create_zip') {
    return (
      <CreateProgressRunner
        gateway={props.gateway}
        request={props.request}
        settings={props.initialSettings}
      />
    );
  }
  return (
    <ExtractionProgressRunner
      gateway={props.gateway}
      request={props.request}
      settings={props.initialSettings}
    />
  );
}

function ExtractionProgressRunner({
  gateway,
  request,
  settings,
}: ProgressWindowRunnerProps) {
  const archivePath = request.paths[0] ?? '';
  const destination =
    request.action === 'extract_here'
      ? extractHereDestination(archivePath)
      : defaultExtractDestination(archivePath);
  const labels = extractionLabels(request.action);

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
  const activeRunRef = useRef<Promise<void> | null>(null);
  const closingRef = useRef(false);
  const startedRef = useRef(false);
  const escapeHandlerRef = useRef<() => void>(() => undefined);
  const closeHandlerRef = useRef<() => void | Promise<void>>(() => undefined);

  async function closeWindow() {
    try {
      await gateway.closeProgressWindow();
    } catch {
      // 창이 이미 닫혔거나 닫지 못해도 작업 결과는 그대로 둔다.
    }
  }

  async function cancelAndClose() {
    if (closingRef.current) return;
    closingRef.current = true;
    const jobId = activeJobIdRef.current;
    if (jobId !== null) {
      let cancelRequested = false;
      try {
        await gateway.cancelExtract(jobId);
        cancelRequested = true;
      } catch {
        // 취소 요청이 실패해도 창은 닫는다.
      }
      const run = activeRunRef.current;
      if (cancelRequested && run !== null) {
        // 진행 중인 풀기가 부분 파일 정리를 마칠 때까지 기다린 뒤 창을 닫는다.
        try {
          await run;
        } catch {
          // 오류 결과는 이미 화면에 반영되고, 창은 닫는다.
        }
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
        error: { code: 'io_error', message: '압축 파일 경로가 없습니다.' },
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

  function startExtraction(password: string | null) {
    const run = runExtraction(password);
    activeRunRef.current = run;
    const clear = () => {
      if (activeRunRef.current === run) activeRunRef.current = null;
    };
    void run.then(clear, clear);
  }

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    startExtraction(null);
    // 처음 열릴 때 한 번만 시작한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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

  function cancelPasswordDialog() {
    setPasswordOpen(false);
    setPasswordInput('');
    setPasswordError(null);
    setResult({
      destination,
      extractedCount: 0,
      status: 'cancelled',
      error: null,
    });
    setPhase('result');
  }

  function cancelConflictDialog() {
    setConflictPrompt(null);
    setApplyToAll(false);
    void handleCancel();
  }

  escapeHandlerRef.current = () => {
    if (passwordOpen) {
      cancelPasswordDialog();
      return;
    }
    if (conflictPrompt !== null) {
      cancelConflictDialog();
      return;
    }
    void cancelAndClose();
  };

  closeHandlerRef.current = () => cancelAndClose();

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      escapeHandlerRef.current();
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
    startExtraction(password);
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
    result?.status === 'completed' ? labels.completedTitle : labels.stoppedTitle;

  return (
    <div className="progress-window">
      <main className="progress-window-body">
        {phase === 'running' ? (
          <section className="status-card" aria-label={labels.progressSectionLabel}>
            <h1>{labels.progressTitle}</h1>
            <p className="progress-count">
              {progress ? `${progress.completed} / ${progress.total}` : '준비 중…'}
            </p>
            {progress && (
              <div
                className="progress-bar"
                role="progressbar"
                aria-label={labels.progressBarLabel}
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
          <section className="status-card" aria-label={labels.resultSectionLabel}>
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
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => cancelPasswordDialog()}
                >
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
              <div className="conflict-meta">
                <p className="conflict-remaining">
                  남은 충돌 {conflictPrompt.conflicts.length - 1}개
                </p>
                <label className="conflict-apply-all">
                  <input
                    type="checkbox"
                    checked={applyToAll}
                    onChange={(event) => setApplyToAll(event.target.checked)}
                    disabled={resolvingConflict}
                  />
                  모두 적용
                </label>
              </div>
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

function createLabels() {
  return {
    progressTitle: '압축하기 진행 중',
    progressBarLabel: '압축하기 진행률',
    progressSectionLabel: '압축하기 진행',
    resultSectionLabel: '압축하기 결과',
    completedTitle: '압축하기 완료',
    stoppedTitle: '압축하기 중단됨',
  };
}

function CreateProgressRunner({ gateway, request, settings }: ProgressWindowRunnerProps) {
  const labels = createLabels();

  const [phase, setPhase] = useState<'setup' | 'running' | 'result'>('setup');
  const [draft, setDraft] = useState<ZipDialogTarget | null>(null);
  const [zipName, setZipName] = useState('');
  const [zipPassword, setZipPassword] = useState('');
  const [zipPasswordConfirm, setZipPasswordConfirm] = useState('');
  const [zipError, setZipError] = useState<string | null>(null);
  const [progress, setProgress] = useState<CreateProgress | null>(null);
  const [result, setResult] = useState<CreateResult | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [conflictPrompt, setConflictPrompt] = useState<ConflictPrompt | null>(null);
  const [resolvingConflict, setResolvingConflict] = useState(false);
  const [revealError, setRevealError] = useState<string | null>(null);

  const activeJobIdRef = useRef<string | null>(null);
  const activeRunRef = useRef<Promise<void> | null>(null);
  const closingRef = useRef(false);
  const startedRef = useRef(false);
  const escapeHandlerRef = useRef<() => void>(() => undefined);
  const closeHandlerRef = useRef<() => void | Promise<void>>(() => undefined);

  async function closeWindow() {
    try {
      await gateway.closeProgressWindow();
    } catch {
      // 창이 이미 닫혔거나 닫지 못해도 작업 결과는 그대로 둔다.
    }
  }

  async function cancelAndClose() {
    if (closingRef.current) return;
    closingRef.current = true;
    const jobId = activeJobIdRef.current;
    if (jobId !== null) {
      let cancelRequested = false;
      try {
        await gateway.cancelCreate(jobId);
        cancelRequested = true;
      } catch {
        // 취소 요청이 실패해도 창은 닫는다.
      }
      const run = activeRunRef.current;
      if (cancelRequested && run !== null) {
        try {
          await run;
        } catch {
          // 오류 결과는 이미 화면에 반영되고, 창은 닫는다.
        }
      }
    }
    await closeWindow();
  }

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    void (async () => {
      try {
        const infos = await gateway.inspectPaths(request.paths);
        if (infos.length === 0) {
          setResult({
            outputPath: '',
            addedCount: 0,
            status: 'failed',
            error: { code: 'io_error', message: '압축할 항목이 없습니다.' },
          });
          setPhase('result');
          return;
        }
        const target = zipDialogTargetForInfos(infos);
        setDraft(target);
        setZipName(target.defaultName);
        setZipPassword('');
        setZipPasswordConfirm('');
        setZipError(null);
      } catch (caught) {
        setResult({
          outputPath: '',
          addedCount: 0,
          status: 'failed',
          error: {
            code: caught instanceof ArchiveError ? caught.code : 'unknown',
            message: errorMessage(caught, '항목을 읽지 못했습니다.'),
          },
        });
        setPhase('result');
      }
    })();
    // 처음 열릴 때 한 번만 항목을 읽는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function runCreate(createRequest: {
    jobId: string;
    outputPath: string;
    sources: string[];
    password: string | null;
  }) {
    const jobId = createRequest.jobId;
    activeJobIdRef.current = jobId;
    setPhase('running');
    setResult(null);
    setRevealError(null);
    setCancelling(false);
    setConflictPrompt(null);
    setResolvingConflict(false);
    setProgress({ jobId, completed: 0, total: 0, currentEntry: null });
    try {
      const outcome = await gateway.createZip(
        createRequest,
        (update) => {
          if (update.jobId === jobId) setProgress(update);
        },
        (prompt) => {
          setResolvingConflict(false);
          setConflictPrompt(prompt);
        },
      );
      setConflictPrompt(null);
      activeJobIdRef.current = null;
      if (outcome.status === 'completed') {
        if (settings.completionAction === 'open_folder') {
          try {
            await gateway.revealFolder(revealTargetForOutput(outcome.outputPath));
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
      setResult({
        outputPath: createRequest.outputPath,
        addedCount: 0,
        status: 'failed',
        error: {
          code: caught instanceof ArchiveError ? caught.code : 'unknown',
          message: errorMessage(caught, '압축하기를 완료하지 못했습니다.'),
        },
      });
      setPhase('result');
    }
  }

  function startCreate(createRequest: {
    jobId: string;
    outputPath: string;
    sources: string[];
    password: string | null;
  }) {
    const run = runCreate(createRequest);
    activeRunRef.current = run;
    const clear = () => {
      if (activeRunRef.current === run) activeRunRef.current = null;
    };
    void run.then(clear, clear);
  }

  async function handleCancel() {
    const jobId = activeJobIdRef.current;
    if (jobId === null || cancelling) return;
    setCancelling(true);
    try {
      await gateway.cancelCreate(jobId);
    } catch {
      setCancelling(false);
    }
  }

  function cancelZipDialog() {
    if (draft === null) return;
    setDraft(null);
    setResult({
      outputPath: joinPath(draft.parentDir, draft.defaultName),
      addedCount: 0,
      status: 'cancelled',
      error: null,
    });
    setPhase('result');
  }

  function cancelConflictDialog() {
    setConflictPrompt(null);
    void handleCancel();
  }

  escapeHandlerRef.current = () => {
    if (draft !== null) {
      cancelZipDialog();
      return;
    }
    if (conflictPrompt !== null) {
      cancelConflictDialog();
      return;
    }
    void cancelAndClose();
  };

  closeHandlerRef.current = () => cancelAndClose();

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      escapeHandlerRef.current();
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

  function handleZipSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft) return;
    const trimmedName = zipName.trim();
    if (trimmedName.length === 0) {
      setZipError('압축 파일 이름을 입력해 주세요.');
      return;
    }
    if (isInvalidZipFileName(trimmedName)) {
      setZipError('사용할 수 없는 문자가 있거나 올바르지 않은 이름입니다.');
      return;
    }
    const finalName = finalZipFileName(trimmedName);
    if (zipPassword !== zipPasswordConfirm) {
      setZipError('비밀번호가 일치하지 않습니다.');
      return;
    }
    const outputPath = joinPath(draft.parentDir, finalName);
    const createRequest = {
      jobId: createJobId(),
      outputPath,
      sources: [...draft.sources],
      password: zipPassword.length > 0 ? zipPassword : null,
    };
    setDraft(null);
    setZipError(null);
    startCreate(createRequest);
  }

  async function handleResolveConflict(action: ConflictAction) {
    const jobId = activeJobIdRef.current;
    if (jobId === null || !conflictPrompt || resolvingConflict) return;
    const prompt = conflictPrompt;
    setResolvingConflict(true);
    setConflictPrompt(null);
    try {
      await gateway.resolveConflict(jobId, { action, applyAll: false });
      setResolvingConflict(false);
    } catch {
      setResolvingConflict(false);
      setConflictPrompt((current) => current ?? prompt);
    }
  }

  async function handleReveal() {
    if (!result || result.outputPath.length === 0) return;
    try {
      await gateway.revealFolder(revealTargetForOutput(result.outputPath));
    } catch (caught) {
      setRevealError(errorMessage(caught, '폴더를 열지 못했습니다.'));
    }
  }

  const resultTitle =
    result?.status === 'completed' ? labels.completedTitle : labels.stoppedTitle;

  return (
    <div className="progress-window">
      <main className="progress-window-body">
        {phase === 'running' ? (
          <section className="status-card" aria-label={labels.progressSectionLabel}>
            <h1>{labels.progressTitle}</h1>
            <p className="progress-count">
              {progress ? `${progress.completed} / ${progress.total}` : '준비 중…'}
            </p>
            {progress && (
              <div
                className="progress-bar"
                role="progressbar"
                aria-label={labels.progressBarLabel}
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
        ) : phase === 'result' && result !== null ? (
          <section className="status-card" aria-label={labels.resultSectionLabel}>
            <h1>{resultTitle}</h1>
            {result.status === 'completed' ? (
              <p>{result.addedCount}개 항목을 압축했습니다.</p>
            ) : result.status === 'cancelled' ? (
              <p>중단됨: ZIP 파일이 저장되지 않았습니다.</p>
            ) : (
              <p>압축하기를 완료하지 못했습니다.</p>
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
            {result.outputPath.length > 0 && (
              <p className="completion-destination">위치: {result.outputPath}</p>
            )}
            <div className="status-actions">
              {result.status === 'completed' && (
                <button
                  type="button"
                  className="primary-button"
                  onClick={() => void handleReveal()}
                >
                  <Icon icon={FolderOpen} />
                  폴더 열기
                </button>
              )}
              <button type="button" className="secondary-button" onClick={() => void closeWindow()}>
                닫기
              </button>
            </div>
          </section>
        ) : null}
      </main>

      {draft !== null && (
        <div className="dialog-backdrop">
          <section
            className="conflict-dialog zip-dialog progress-zip-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="progress-zip-title"
          >
            <h1 id="progress-zip-title">ZIP으로 압축하기</h1>
            <form className="password-form progress-zip-form" onSubmit={handleZipSubmit}>
              <div className="progress-zip-field">
                <label className="password-label" htmlFor="progress-zip-name">
                  압축 파일 이름
                </label>
                <input
                  id="progress-zip-name"
                  className="password-input"
                  value={zipName}
                  onChange={(event) => setZipName(event.target.value)}
                  autoComplete="off"
                  autoFocus
                />
              </div>
              <div className="progress-zip-row">
                <div className="progress-zip-field">
                  <label className="password-label" htmlFor="progress-zip-password">
                    비밀번호 (선택)
                  </label>
                  <input
                    id="progress-zip-password"
                    className="password-input"
                    type="password"
                    value={zipPassword}
                    onChange={(event) => setZipPassword(event.target.value)}
                    autoComplete="new-password"
                  />
                </div>
                <div className="progress-zip-field">
                  <label className="password-label" htmlFor="progress-zip-password-confirm">
                    비밀번호 확인
                  </label>
                  <input
                    id="progress-zip-password-confirm"
                    className="password-input"
                    type="password"
                    value={zipPasswordConfirm}
                    onChange={(event) => setZipPasswordConfirm(event.target.value)}
                    autoComplete="new-password"
                  />
                </div>
              </div>
              <p className="zip-location">저장 위치: {draft.parentDir}</p>
              {zipError !== null && (
                <p className="password-error" role="alert">
                  {zipError}
                </p>
              )}
              <div className="dialog-actions">
                <button type="button" className="secondary-button" onClick={() => cancelZipDialog()}>
                  취소
                </button>
                <button type="submit" className="primary-button">
                  압축하기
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
            aria-labelledby="progress-zip-conflict-title"
          >
            <h1 id="progress-zip-conflict-title">같은 이름의 ZIP 파일이 있습니다</h1>
            <p>이미 같은 이름의 ZIP 파일이 있습니다. 어떻게 처리할지 선택해 주세요.</p>
            <p className="conflict-name">
              {archiveDisplayName(conflictPrompt.conflicts[0] ?? '')}
            </p>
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
                onClick={() => void handleResolveConflict('rename')}
                disabled={resolvingConflict}
              >
                이름 바꿔 저장
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() => void handleCancel()}
                disabled={resolvingConflict || cancelling}
              >
                취소
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
