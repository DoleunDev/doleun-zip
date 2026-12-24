import { Fragment, useEffect, useMemo, useState } from 'react';
import {
  ArchiveError,
  type AppSettings,
  type ArchiveEntry,
  type ConflictAction,
  type ConflictPrompt,
  type ExtractProgress,
  type ExtractResult,
  type Gateway,
} from './contract';
import { archiveDisplayName, defaultExtractDestination, formatSize } from './format';
import { listChildren, type FolderChild } from './folderView';
import { isImageName } from './images';
import {
  COMPLETION_OPTIONS,
  DEFAULT_SETTINGS,
  THEME_OPTIONS,
  normalizeSettings,
} from './settings';
import { applyThemePreference, resolveTheme, type Theme } from './theme';
import { Viewer, type ViewerImage } from './Viewer';

interface AppProps {
  gateway: Gateway;
  initialSettings?: AppSettings;
}

interface ViewerState {
  images: ViewerImage[];
  startIndex: number;
}

interface ArchiveView {
  path: string;
  entries: ArchiveEntry[];
  currentDir: string[];
  selectedPaths: string[];
}

interface ActiveJob {
  jobId: string;
}

type PasswordPrompt =
  | { kind: 'open'; path: string }
  | { kind: 'extract'; destination: string; entries: string[] | null };

function createJobId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function createArchiveView(path: string, entries: ArchiveEntry[]): ArchiveView {
  return { path, entries, currentDir: [], selectedPaths: [] };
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

export function App({ gateway, initialSettings }: AppProps) {
  const [archive, setArchive] = useState<ArchiveView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [settings, setSettings] = useState<AppSettings>(() =>
    normalizeSettings(initialSettings ?? DEFAULT_SETTINGS),
  );
  const [theme, setTheme] = useState<Theme>(() =>
    resolveTheme((initialSettings ?? DEFAULT_SETTINGS).theme),
  );
  const [screen, setScreen] = useState<'main' | 'settings'>('main');
  const [viewer, setViewer] = useState<ViewerState | null>(null);
  const [job, setJob] = useState<ActiveJob | null>(null);
  const [progress, setProgress] = useState<ExtractProgress | null>(null);
  const [completion, setCompletion] = useState<ExtractResult | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [conflictPrompt, setConflictPrompt] = useState<ConflictPrompt | null>(null);
  const [applyToAll, setApplyToAll] = useState(false);
  const [resolvingConflict, setResolvingConflict] = useState(false);
  const [archivePassword, setArchivePassword] = useState<string | null>(null);
  const [passwordPrompt, setPasswordPrompt] = useState<PasswordPrompt | null>(null);
  const [passwordInput, setPasswordInput] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordBusy, setPasswordBusy] = useState(false);

  useEffect(() => {
    setTheme(applyThemePreference(settings.theme));
  }, [settings.theme]);

  useEffect(() => {
    if (settings.theme !== 'system' || typeof window.matchMedia !== 'function') return undefined;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = () => {
      setTheme(applyThemePreference('system'));
    };
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', handleChange);
      return () => media.removeEventListener('change', handleChange);
    }
    return undefined;
  }, [settings.theme]);

  const archiveName = archive ? archiveDisplayName(archive.path) : null;
  const children = useMemo(
    () => (archive ? listChildren(archive.entries, archive.currentDir) : []),
    [archive],
  );

  function showPasswordPrompt(prompt: PasswordPrompt, error: string | null) {
    setPasswordPrompt(prompt);
    setPasswordInput('');
    setPasswordError(error);
    setPasswordBusy(false);
  }

  function closePasswordPrompt() {
    setPasswordPrompt(null);
    setPasswordInput('');
    setPasswordError(null);
    setPasswordBusy(false);
  }

  async function updateSettings(next: AppSettings) {
    const previous = settings;
    const normalized = normalizeSettings(next);
    setSettings(normalized);
    try {
      const saved = await gateway.saveSettings(normalized);
      setSettings(normalizeSettings(saved));
    } catch (caught) {
      setSettings(previous);
      setError(errorMessage(caught, '설정을 저장하지 못했습니다.'));
    }
  }

  async function handleOpen() {
    setError(null);
    setNotice(null);
    setViewer(null);
    setScreen('main');
    setBusy(true);
    let picked: string | null = null;
    try {
      picked = await gateway.pickArchive();
      if (picked === null) return;
      const listing = await gateway.listArchive(picked);
      if (listing.passwordRequired) {
        setArchive(null);
        setCompletion(null);
        setArchivePassword(null);
        showPasswordPrompt({ kind: 'open', path: picked }, null);
        return;
      }
      setArchive(createArchiveView(picked, listing.entries));
      setArchivePassword(null);
      setCompletion(null);
      closePasswordPrompt();
    } catch (caught) {
      setArchive(null);
      setCompletion(null);
      setArchivePassword(null);
      if (picked !== null && isPasswordError(caught)) {
        showPasswordPrompt(
          { kind: 'open', path: picked },
          errorMessage(caught, '비밀번호를 입력해 주세요.'),
        );
        return;
      }
      setError(errorMessage(caught, '파일을 열지 못했습니다.'));
    } finally {
      setBusy(false);
    }
  }

  async function handlePasswordSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!passwordPrompt || passwordBusy) return;
    if (passwordInput.length === 0) {
      setPasswordError('비밀번호를 입력해 주세요.');
      return;
    }
    const password = passwordInput;
    const prompt = passwordPrompt;
    setPasswordBusy(true);
    setPasswordError(null);
    try {
      if (prompt.kind === 'open') {
        const listing = await gateway.listArchive(prompt.path, password);
        setArchive(createArchiveView(prompt.path, listing.entries));
        setArchivePassword(password);
        setCompletion(null);
        setNotice(null);
        setScreen('main');
        closePasswordPrompt();
        return;
      }
      setArchivePassword(password);
      closePasswordPrompt();
      await startExtraction(prompt.destination, prompt.entries, password);
    } catch (caught) {
      setPasswordBusy(false);
      setPasswordInput('');
      setPasswordError(errorMessage(caught, '비밀번호를 확인하지 못했습니다.'));
    }
  }

  function showConflictPrompt(prompt: ConflictPrompt | null) {
    setConflictPrompt(prompt);
    setApplyToAll(false);
    setResolvingConflict(false);
  }

  async function applyCompletionAction(result: ExtractResult) {
    if (result.status !== 'completed') {
      setCompletion(result);
      return;
    }
    if (settings.completionAction === 'show_completion') {
      setCompletion(result);
      return;
    }
    setCompletion(null);
    if (settings.completionAction === 'open_folder') {
      try {
        await gateway.revealFolder(result.destination);
      } catch (caught) {
        setError(errorMessage(caught, '폴더를 열지 못했습니다.'));
      }
      return;
    }
    try {
      await gateway.closeWindow();
    } catch (caught) {
      setError(errorMessage(caught, '창을 닫지 못했습니다.'));
    }
  }

  async function startExtraction(
    destination: string,
    entries: string[] | null,
    passwordOverride?: string,
  ) {
    if (!archive || job !== null) return;
    setError(null);
    setNotice(null);
    setCompletion(null);
    setCancelling(false);
    showConflictPrompt(null);
    const password = passwordOverride ?? archivePassword;
    const jobId = createJobId();
    setJob({ jobId });
    setProgress({ jobId, completed: 0, total: 0, currentEntry: null });
    try {
      const result = await gateway.extractArchive(
        { jobId, archivePath: archive.path, destination, entries, password },
        (update) => setProgress(update),
        (prompt) => showConflictPrompt(prompt),
      );
      setJob(null);
      setProgress(null);
      await applyCompletionAction(result);
    } catch (caught) {
      setJob(null);
      setProgress(null);
      if (isPasswordError(caught)) {
        setArchivePassword(null);
        showPasswordPrompt(
          { kind: 'extract', destination, entries },
          errorMessage(caught, '비밀번호를 입력해 주세요.'),
        );
        return;
      }
      setError(errorMessage(caught, '풀지 못했습니다.'));
    } finally {
      showConflictPrompt(null);
    }
  }

  async function handleResolveConflict(action: ConflictAction) {
    if (!job || !conflictPrompt || resolvingConflict) return;
    setResolvingConflict(true);
    try {
      await gateway.resolveConflict(job.jobId, { action, applyAll: applyToAll });
    } catch (caught) {
      setResolvingConflict(false);
      setError(errorMessage(caught, '충돌 처리 방법을 적용하지 못했습니다.'));
    }
  }

  async function handleExtractAll() {
    if (!archive) return;
    await startExtraction(defaultExtractDestination(archive.path), null);
  }

  async function handleExtractSelected() {
    if (!archive || archive.selectedPaths.length === 0) return;
    await startExtraction(defaultExtractDestination(archive.path), [...archive.selectedPaths]);
  }

  async function handleExtractToFolder() {
    if (!archive || job !== null) return;
    setError(null);
    try {
      const folder = await gateway.pickFolder();
      if (folder === null) return;
      await startExtraction(folder, null);
    } catch (caught) {
      setError(errorMessage(caught, '폴더를 선택하지 못했습니다.'));
    }
  }

  async function handleCancel() {
    if (!job || cancelling) return;
    setCancelling(true);
    try {
      await gateway.cancelExtract(job.jobId);
    } catch (caught) {
      setCancelling(false);
      setError(errorMessage(caught, '취소하지 못했습니다.'));
    }
  }

  async function handleReveal() {
    if (!completion) return;
    try {
      await gateway.revealFolder(completion.destination);
    } catch (caught) {
      setError(errorMessage(caught, '폴더를 열지 못했습니다.'));
    }
  }

  function enterFolder(child: FolderChild) {
    if (!archive) return;
    setArchive({
      ...archive,
      currentDir: [...archive.currentDir, child.name],
    });
  }

  function handleEntryDoubleClick(child: FolderChild) {
    if (!archive) return;
    if (child.isDir) {
      setNotice(null);
      enterFolder(child);
      return;
    }
    if (!isImageName(child.name)) {
      setNotice('내부에서 열 수 없는 형식입니다.');
      return;
    }
    const images = listChildren(archive.entries, archive.currentDir)
      .filter((item) => !item.isDir && isImageName(item.name))
      .map((item) => ({ path: item.path, name: item.name }));
    const foundIndex = images.findIndex((item) => item.path === child.path);
    if (foundIndex < 0) return;
    setNotice(null);
    setError(null);
    setViewer({ images, startIndex: foundIndex });
  }

  function handleEntryKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, child: FolderChild) {
    if (event.key === 'Enter') {
      event.preventDefault();
      handleEntryDoubleClick(child);
    }
  }

  function toggleSelected(path: string) {
    setArchive((current) => {
      if (!current) return current;
      const selectedPaths = current.selectedPaths.includes(path)
        ? current.selectedPaths.filter((item) => item !== path)
        : [...current.selectedPaths, path];
      return { ...current, selectedPaths };
    });
  }

  function goToDir(depth: number) {
    if (!archive) return;
    setArchive({
      ...archive,
      currentDir: archive.currentDir.slice(0, depth),
    });
  }

  function handleToggleTheme() {
    const resolved = resolveTheme(settings.theme);
    const nextTheme = resolved === 'dark' ? 'light' : 'dark';
    void updateSettings({ ...settings, theme: nextTheme });
  }

  const archiveContent = archive ? (
    job !== null ? (
      <>
        <section className="status-card" aria-label="풀기 진행">
          <h1>푸는 중</h1>
          <p className="progress-count">
            {progress ? `${progress.completed} / ${progress.total}` : '준비 중…'}
          </p>
          {progress && (
            <div
              className="progress-bar"
              role="progressbar"
              aria-label="풀기 진행률"
              aria-valuemin={0}
              aria-valuemax={progress.total}
              aria-valuenow={progress.completed}
            >
              <span
                style={{
                  width: `${progress.total > 0 ? Math.round((progress.completed / progress.total) * 100) : 0}%`,
                }}
              />
            </div>
          )}
          {progress?.currentEntry && <p className="progress-entry">{progress.currentEntry}</p>}
          <button type="button" className="secondary-button" onClick={handleCancel} disabled={cancelling}>
            {cancelling ? '취소 중…' : '취소'}
          </button>
        </section>
        {conflictPrompt !== null && (
          <div className="dialog-backdrop">
            <section
              className="conflict-dialog"
              role="dialog"
              aria-modal="true"
              aria-labelledby="conflict-title"
            >
              <h1 id="conflict-title">같은 이름의 파일이 있습니다</h1>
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
                  onClick={() => handleResolveConflict('overwrite')}
                  disabled={resolvingConflict}
                >
                  덮어쓰기
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => handleResolveConflict('skip')}
                  disabled={resolvingConflict}
                >
                  건너뛰기
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => handleResolveConflict('rename')}
                  disabled={resolvingConflict}
                >
                  이름 바꿔 저장
                </button>
              </div>
            </section>
          </div>
        )}
      </>
    ) : completion !== null ? (
      <section className="status-card" aria-label="풀기 결과">
        <h1>{completion.status === 'completed' ? '풀기 완료' : '풀기 중단됨'}</h1>
        {completion.status === 'completed' ? (
          <p>{completion.extractedCount}개 항목을 풀었습니다.</p>
        ) : (
          <p>중단됨: 이미 {completion.extractedCount}개 풀림</p>
        )}
        {completion.status === 'failed' && completion.error && (
          <p className="completion-error" role="alert">
            {completion.error.message}
          </p>
        )}
        <p className="completion-destination">위치: {completion.destination}</p>
        <div className="status-actions">
          <button type="button" className="primary-button" onClick={handleReveal}>
            폴더 열기
          </button>
          <button type="button" className="secondary-button" onClick={() => setCompletion(null)}>
            목록으로
          </button>
        </div>
      </section>
    ) : (
      <section aria-label="압축 파일 목록">
        <div className="archive-header">
          <h1>{archiveName}</h1>
          <span className="entry-count">{archive.entries.length}개 항목</span>
        </div>

        <nav className="breadcrumb" aria-label="현재 경로">
          <button
            type="button"
            onClick={() => goToDir(0)}
            aria-current={archive.currentDir.length === 0 ? 'page' : undefined}
          >
            {archiveName}
          </button>
          {archive.currentDir.map((segment, index) => (
            <Fragment key={`${segment}-${index}`}>
              <span className="breadcrumb-sep" aria-hidden="true">
                ›
              </span>
              <button
                type="button"
                onClick={() => goToDir(index + 1)}
                aria-current={index === archive.currentDir.length - 1 ? 'page' : undefined}
              >
                {segment}
              </button>
            </Fragment>
          ))}
        </nav>

        <div className="archive-actions">
          <button type="button" className="primary-button" onClick={handleExtractAll}>
            전체 풀기
          </button>
          <button
            type="button"
            className="secondary-button"
            onClick={handleExtractSelected}
            disabled={archive.selectedPaths.length === 0}
          >
            선택 항목 풀기
          </button>
          <button type="button" className="secondary-button" onClick={handleExtractToFolder}>
            다른 폴더에 풀기
          </button>
          {archive.selectedPaths.length > 0 && (
            <span className="selection-count">{archive.selectedPaths.length}개 선택됨</span>
          )}
        </div>

        <div className="panel">
          {children.length === 0 ? (
            <div className="empty-state">이 폴더는 비어 있습니다.</div>
          ) : (
            <ul className="entry-list" aria-label="압축 파일 항목">
              {children.map((child) => (
                <li key={child.path} className="entry-item">
                  <input
                    type="checkbox"
                    className="entry-check"
                    aria-label={`${child.name} 선택`}
                    checked={archive.selectedPaths.includes(child.path)}
                    onChange={() => toggleSelected(child.path)}
                  />
                  <button
                    type="button"
                    className="entry-row"
                    data-dir={child.isDir}
                    aria-label={child.name}
                    onDoubleClick={() => handleEntryDoubleClick(child)}
                    onKeyDown={(event) => handleEntryKeyDown(event, child)}
                  >
                    <span className="entry-icon" aria-hidden="true">
                      {child.isDir ? '▸' : '·'}
                    </span>
                    <span className="entry-name">{child.name}</span>
                    {!child.isDir && <span className="entry-meta">{formatSize(child.size)}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    )
  ) : (
    <section className="home-card" aria-label="시작">
      <h1>압축 파일 열기</h1>
      <p>컴퓨터에서 압축 파일을 골라 안에 든 항목을 확인하세요.</p>
      <button type="button" className="primary-button" onClick={handleOpen} disabled={busy}>
        {busy ? '여는 중…' : '압축 파일 열기'}
      </button>
    </section>
  );

  const settingsContent = (
    <section className="settings-card" aria-label="설정">
      <div className="settings-header">
        <h1>설정</h1>
        <button type="button" className="secondary-button" onClick={() => setScreen('main')}>
          뒤로
        </button>
      </div>
      <fieldset className="settings-group">
        <legend>테마</legend>
        <div className="settings-options">
          {THEME_OPTIONS.map((option) => (
            <label key={option.value} className="settings-option">
              <input
                type="radio"
                name="theme"
                value={option.value}
                checked={settings.theme === option.value}
                onChange={() => void updateSettings({ ...settings, theme: option.value })}
              />
              <span>{option.label}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="settings-group">
        <legend>풀기 완료 동작</legend>
        <div className="settings-options">
          {COMPLETION_OPTIONS.map((option) => (
            <label key={option.value} className="settings-option">
              <input
                type="radio"
                name="completion-action"
                value={option.value}
                checked={settings.completionAction === option.value}
                onChange={() =>
                  void updateSettings({ ...settings, completionAction: option.value })
                }
              />
              <span>{option.label}</span>
            </label>
          ))}
        </div>
      </fieldset>
    </section>
  );

  if (viewer !== null && archive !== null) {
    return (
      <div className="app">
        <Viewer
          gateway={gateway}
          archivePath={archive.path}
          password={archivePassword}
          images={viewer.images}
          startIndex={viewer.startIndex}
          onClose={() => setViewer(null)}
        />
      </div>
    );
  }

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">Doleun_Zip</span>
        <div className="topbar-actions">
          <button
            type="button"
            className="topbar-action"
            onClick={handleToggleTheme}
            aria-label={theme === 'dark' ? '라이트 모드로 전환' : '다크 모드로 전환'}
          >
            {theme === 'dark' ? '라이트' : '다크'}
          </button>
          {screen !== 'settings' && (
            <button
              type="button"
              className="topbar-action"
              onClick={() => {
                setScreen('settings');
                setNotice(null);
              }}
              disabled={job !== null}
            >
              설정
            </button>
          )}
          {archive !== null && (
            <button type="button" className="topbar-action" onClick={handleOpen} disabled={busy || job !== null}>
              다른 파일 열기
            </button>
          )}
        </div>
      </header>
      <main className="main">
        {error !== null && (
          <div className="alert" role="alert">
            {error}
          </div>
        )}
        {screen === 'settings' ? (
          settingsContent
        ) : (
          <>
            {notice !== null && (
              <div className="notice" role="alert">
                {notice}
              </div>
            )}
            {archiveContent}
          </>
        )}
      </main>
      {passwordPrompt !== null && (
        <div className="dialog-backdrop">
          <section
            className="conflict-dialog password-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="password-title"
          >
            <h1 id="password-title">비밀번호가 필요합니다</h1>
            <p>비밀번호로 보호된 압축 파일입니다. 비밀번호를 입력해 주세요.</p>
            <form className="password-form" onSubmit={handlePasswordSubmit}>
              <label className="password-label" htmlFor="password-input">
                비밀번호
              </label>
              <input
                id="password-input"
                className="password-input"
                type="password"
                value={passwordInput}
                onChange={(event) => setPasswordInput(event.target.value)}
                disabled={passwordBusy}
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
                  onClick={closePasswordPrompt}
                  disabled={passwordBusy}
                >
                  취소
                </button>
                <button type="submit" className="primary-button" disabled={passwordBusy}>
                  {passwordBusy ? '확인 중…' : '확인'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}
