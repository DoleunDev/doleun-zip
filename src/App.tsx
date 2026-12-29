import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronRight,
  File,
  Folder,
  FolderOpen,
  Home,
  Keyboard,
  Menu,
  Minus,
  Settings,
  Square,
  X,
} from 'lucide-react';
import {
  ArchiveError,
  type AppSettings,
  type ArchiveEntry,
  type ArchiveErrorPayload,
  type ConflictAction,
  type ConflictPrompt,
  type CreateProgress,
  type CreateResult,
  type CreateZipRequest,
  type ExtractProgress,
  type ExtractResult,
  type Gateway,
  type LaunchRequest,
  type PathInfo,
  type ReadingPosition,
  type UpdateInfo,
  type WindowProfileKind,
} from './contract';
import {
  archiveDisplayName,
  defaultExtractDestination,
  extractHereDestination,
  formatSize,
  isArchiveName,
  joinPath,
} from './format';
import {
  revealTargetForOutput,
  validateZipDialogInput,
  validateZipSplitInput,
  ZIP_SPLIT_OPTIONS,
  zipDialogTargetForInfos,
  type ZipSplitChoice,
} from './zipTarget';
import { errorMessage, createJobId, isPasswordError } from './extraction';
import { ProgressMeter } from './ProgressMeter';
import { initialProgress } from './progress';
import { listChildren, type FolderChild } from './folderView';
import { collectAllImages } from './imageOrder';
import { isImageName } from './images';
import {
  COMPLETION_OPTIONS,
  DEFAULT_SETTINGS,
  DOUBLE_PAGE_DIRECTION_OPTIONS,
  THEME_OPTIONS,
  VIEWER_FIT_MODE_OPTIONS,
  VIEWER_MODE_OPTIONS,
  loadInitialSettings,
  normalizeSettings,
} from './settings';
import { applyThemePreference } from './theme';
import { LoadingCard } from './LoadingScreen';
import { Icon } from './Icon';
import { ShortcutsDialog } from './ShortcutsDialog';
import { Viewer, type ViewerImage } from './Viewer';

interface AppProps {
  gateway: Gateway;
  initialSettings?: AppSettings;
  settingsPromise?: Promise<AppSettings>;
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

interface ZipDraft {
  sources: string[];
  parentDir: string;
  initialName: string;
}

const LAUNCH_BATCH_MS = 500;

type SettingsTab = 'general' | 'archive' | 'viewer';

const SETTINGS_TABS: { id: SettingsTab; label: string }[] = [
  { id: 'general', label: '일반' },
  { id: 'archive', label: '풀기·압축' },
  { id: 'viewer', label: '뷰어' },
];

interface ContinueTarget {
  images: ViewerImage[];
  startIndex: number;
  page: number;
}

type PasswordPrompt =
  | { kind: 'open'; path: string }
  | { kind: 'extract'; destination: string; entries: string[] | null }
  | { kind: 'each' };

interface EachExtractItem {
  archivePath: string;
  destination: string;
  status: 'pending' | 'completed' | 'failed' | 'cancelled';
  extractedCount: number;
  error: ArchiveErrorPayload | null;
}

interface EachExtractState {
  items: EachExtractItem[];
  activeIndex: number | null;
  progress: ExtractProgress | null;
  cancelling: boolean;
  done: boolean;
}

function entryKindLabel(child: FolderChild): string {
  if (child.isDir) return '폴더';
  return isImageName(child.name) ? '이미지' : '파일';
}

function directorySize(entries: ArchiveEntry[], dir: string[]): number {
  const prefix = dir.length > 0 ? `${dir.join('/')}/` : '';
  return entries.reduce((sum, entry) => {
    if (entry.isDir) return sum;
    if (prefix && !entry.path.startsWith(prefix)) return sum;
    return sum + entry.size;
  }, 0);
}

function selectedSize(entries: ArchiveEntry[], paths: string[]): number {
  return paths.reduce((total, path) => {
    const prefix = `${path}/`;
    return (
      total +
      entries.reduce((sum, entry) => {
        if (entry.isDir) return sum;
        if (entry.path === path || entry.path.startsWith(prefix)) return sum + entry.size;
        return sum;
      }, 0)
    );
  }, 0);
}

function createArchiveView(path: string, entries: ArchiveEntry[]): ArchiveView {
  return { path, entries, currentDir: [], selectedPaths: [] };
}

function resolveContinueTarget(
  entries: ArchiveEntry[],
  position: ReadingPosition | null,
): ContinueTarget | null {
  if (!position || position.entryPath.length === 0) return null;
  const images = collectAllImages(entries);
  const wanted = position.entryPath.toLowerCase();
  const startIndex = images.findIndex((image) => image.path.toLowerCase() === wanted);
  if (startIndex < 0) return null;
  return { images, startIndex, page: startIndex + 1 };
}

export function App({ gateway, initialSettings, settingsPromise }: AppProps) {
  const [archive, setArchive] = useState<ArchiveView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [settings, setSettings] = useState<AppSettings>(() =>
    normalizeSettings(initialSettings ?? DEFAULT_SETTINGS),
  );
  const [settingsReady, setSettingsReady] = useState(initialSettings !== undefined);
  const [launchChecked, setLaunchChecked] = useState(false);
  const [archiveLoading, setArchiveLoading] = useState(false);
  const [screen, setScreen] = useState<'main' | 'settings'>('main');
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('general');
  const [viewer, setViewer] = useState<ViewerState | null>(null);
  const [job, setJob] = useState<ActiveJob | null>(null);
  const [progress, setProgress] = useState<ExtractProgress | null>(null);
  const [completion, setCompletion] = useState<ExtractResult | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [conflictPrompt, setConflictPrompt] = useState<ConflictPrompt | null>(null);
  const [applyToAll, setApplyToAll] = useState(false);
  const [resolvingConflict, setResolvingConflict] = useState(false);
  const [archivePassword, setArchivePassword] = useState<string | null>(null);
  const [readingPosition, setReadingPosition] = useState<ReadingPosition | null>(null);
  const [droppedArchives, setDroppedArchives] = useState<string[] | null>(null);
  const [passwordPrompt, setPasswordPrompt] = useState<PasswordPrompt | null>(null);
  const [passwordInput, setPasswordInput] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [zipDraft, setZipDraft] = useState<ZipDraft | null>(null);
  const [zipName, setZipName] = useState('');
  const [zipPassword, setZipPassword] = useState('');
  const [zipPasswordConfirm, setZipPasswordConfirm] = useState('');
  const [zipSplitChoice, setZipSplitChoice] = useState<ZipSplitChoice>('none');
  const [zipSplitCustom, setZipSplitCustom] = useState('');
  const [zipError, setZipError] = useState<string | null>(null);
  const [createJob, setCreateJob] = useState<ActiveJob | null>(null);
  const [createProgress, setCreateProgress] = useState<CreateProgress | null>(null);
  const [createCompletion, setCreateCompletion] = useState<CreateResult | null>(null);
  const [createCancelling, setCreateCancelling] = useState(false);
  const [createConflictPrompt, setCreateConflictPrompt] = useState<ConflictPrompt | null>(null);
  const [resolvingCreateConflict, setResolvingCreateConflict] = useState(false);
  const [eachView, setEachView] = useState<EachExtractState | null>(null);
  const [eachConflictPrompt, setEachConflictPrompt] = useState<ConflictPrompt | null>(null);
  const [eachApplyToAll, setEachApplyToAll] = useState(false);
  const [resolvingEachConflict, setResolvingEachConflict] = useState(false);
  const [associationIssue, setAssociationIssue] = useState<string | null>(null);
  const [openingAssociation, setOpeningAssociation] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const menuOpenRef = useRef(menuOpen);
  menuOpenRef.current = menuOpen;
  const shortcutsWasOpenRef = useRef(false);
  const viewerRef = useRef<ViewerState | null>(viewer);
  viewerRef.current = viewer;
  const viewerPendingRef = useRef<ViewerState | null>(null);
  const viewerOpenRef = useRef(false);
  const profileTransitionRef = useRef(0);
  const windowProfileQueueRef = useRef<Promise<void>>(Promise.resolve());

  // main.tsx가 설정을 읽으며 초기 테마를 먼저 적용한 경우 첫 효과에서는 다시 적용하지 않는다.
  const skipInitialThemeApplyRef = useRef(settingsPromise !== undefined);
  const archivePathRef = useRef<string | null>(null);
  const archiveLoadTokenRef = useRef(0);
  const readingPositionTokenRef = useRef(0);
  const dropHandlerRef = useRef<(paths: string[]) => void>(() => undefined);
  const launchHandlerRef = useRef<(requests: LaunchRequest[]) => void>(() => undefined);
  const launchFlushRef = useRef<() => void>(() => undefined);
  const createZipBufferRef = useRef<string[]>([]);
  const extractEachBufferRef = useRef<string[]>([]);
  const launchBufferTimerRef = useRef<number | null>(null);
  const eachRunningRef = useRef(false);
  const eachInboxRef = useRef<string[]>([]);
  const eachCompletedAtRef = useRef(0);
  const eachJobIdRef = useRef<string | null>(null);
  const eachCancelRequestedRef = useRef(false);
  const eachPasswordResolverRef = useRef<((value: string | null) => void) | null>(null);
  const eachBatchConflictRef = useRef<ConflictAction | null>(null);
  const titlebarMenuRef = useRef<HTMLDivElement | null>(null);
  const titlebarMenuButtonRef = useRef<HTMLButtonElement | null>(null);
  const entryListRef = useRef<HTMLUListElement | null>(null);
  const pendingEntryFocusRef = useRef<string | null>(null);

  useEffect(() => {
    if (initialSettings !== undefined) return undefined;
    let active = true;
    const load = settingsPromise ?? loadInitialSettings(gateway);
    void load.then((loadedSettings) => {
      if (!active) return;
      setSettings(loadedSettings);
      setSettingsReady(true);
    });
    return () => {
      active = false;
    };
  }, [gateway, initialSettings, settingsPromise]);

  useEffect(() => {
    if (!settingsReady) return;
    if (skipInitialThemeApplyRef.current) {
      skipInitialThemeApplyRef.current = false;
      return;
    }
    applyThemePreference(settings.theme);
  }, [settings.theme, settingsReady]);

  useEffect(() => {
    if (!menuOpen) return undefined;
    function handlePointerDown(event: MouseEvent) {
      const target = event.target as Node;
      if (
        titlebarMenuRef.current?.contains(target) ||
        titlebarMenuButtonRef.current?.contains(target)
      ) {
        return;
      }
      setMenuOpen(false);
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setMenuOpen(false);
    }
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (shortcutsOpen) {
        if (event.key === 'Escape') {
          event.preventDefault();
          closeShortcuts();
        } else if (event.key === 'F11') {
          event.preventDefault();
        }
        return;
      }
      if (event.key === 'F11') {
        if (viewer === null) event.preventDefault();
        return;
      }
      if (event.key !== 'Escape') return;
      if (event.defaultPrevented) return;
      if (menuOpenRef.current) return;
      if (viewer !== null) return;
      event.preventDefault();
      if (passwordPrompt !== null) {
        if (!passwordBusy) handlePasswordCancel();
        return;
      }
      if (conflictPrompt !== null) {
        setConflictPrompt(null);
        setApplyToAll(false);
        void handleCancel();
        return;
      }
      if (createConflictPrompt !== null) {
        setCreateConflictPrompt(null);
        void handleCancelCreate();
        return;
      }
      if (eachConflictPrompt !== null) {
        setEachConflictPrompt(null);
        setEachApplyToAll(false);
        void handleCancelEach();
        return;
      }
      if (zipDraft !== null) {
        closeZipDialog();
        return;
      }
      if (screen === 'settings') {
        setScreen('main');
        return;
      }
      if (job !== null || createJob !== null || eachInProgress) return;
      void gateway.closeWindow().catch(() => undefined);
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  useEffect(() => {
    if (settings.theme !== 'system' || typeof window.matchMedia !== 'function') return undefined;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = () => {
      applyThemePreference('system');
    };
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', handleChange);
      return () => media.removeEventListener('change', handleChange);
    }
    return undefined;
  }, [settings.theme]);

  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | null = null;
    gateway
      .onFileDrop((paths) => dropHandlerRef.current(paths))
      .then((off) => {
        if (cancelled) off();
        else unsubscribe = off;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [gateway]);

  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | null = null;
    gateway
      .onLaunchRequest((requests) => launchHandlerRef.current(requests))
      .then((off) => {
        if (cancelled) {
          off();
          return undefined;
        }
        unsubscribe = off;
        return gateway.takeLaunchRequests().then((requests) => {
          if (!cancelled && requests.length > 0) launchHandlerRef.current(requests);
        });
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLaunchChecked(true);
      });
    return () => {
      cancelled = true;
      unsubscribe?.();
      if (launchBufferTimerRef.current !== null) {
        window.clearTimeout(launchBufferTimerRef.current);
        launchBufferTimerRef.current = null;
      }
      createZipBufferRef.current = [];
      extractEachBufferRef.current = [];
      eachInboxRef.current = [];
      const resolver = eachPasswordResolverRef.current;
      eachPasswordResolverRef.current = null;
      resolver?.(null);
    };
  }, [gateway]);

  useEffect(() => {
    if (!settingsReady || !settings.autoUpdate) {
      setUpdateInfo(null);
      return undefined;
    }
    let active = true;
    gateway
      .checkForUpdate()
      .then((info) => {
        if (active) setUpdateInfo(info);
      })
      .catch((caught) => {
        if (active) {
          setError(
            errorMessage(
              caught,
              '새 버전을 확인하지 못했습니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.',
            ),
          );
        }
      });
    return () => {
      active = false;
    };
  }, [gateway, settings.autoUpdate, settingsReady]);

  useEffect(() => {
    if (!settingsReady || !settings.fileAssociation) {
      setAssociationIssue(null);
      return undefined;
    }
    let cancelled = false;
    const refresh = () => {
      gateway
        .getFileAssociationIssue()
        .then((issue) => {
          if (!cancelled) setAssociationIssue(issue);
        })
        .catch(() => undefined);
    };
    refresh();
    const timer = window.setInterval(refresh, 1500);
    window.addEventListener('focus', refresh);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [gateway, settings.fileAssociation, settingsReady]);

  const eachInProgress = eachView !== null && !eachView.done;
  const eachCanApplyToAll =
    eachConflictPrompt !== null &&
    (eachConflictPrompt.conflicts.length > 1 ||
      (eachView !== null &&
        eachView.activeIndex !== null &&
        eachView.activeIndex < eachView.items.length - 1));

  const archiveName = archive ? archiveDisplayName(archive.path) : null;
  const children = useMemo(
    () => (archive ? listChildren(archive.entries, archive.currentDir) : []),
    [archive],
  );
  const archiveHasImages = useMemo(
    () => (archive ? archive.entries.some((entry) => !entry.isDir && isImageName(entry.path)) : false),
    [archive],
  );
  const continueTarget = useMemo(
    () => (archive ? resolveContinueTarget(archive.entries, readingPosition) : null),
    [archive, readingPosition],
  );

  const archiveFolderKey = archive
    ? JSON.stringify([archive.path, archive.currentDir])
    : null;
  const archiveListVisible =
    screen === 'main' &&
    viewer === null &&
    archive !== null &&
    !archiveLoading &&
    eachView === null &&
    droppedArchives === null &&
    createJob === null &&
    createCompletion === null &&
    job === null &&
    completion === null;
  const entryListFocusReady =
    archiveListVisible &&
    !menuOpen &&
    !shortcutsOpen &&
    passwordPrompt === null &&
    conflictPrompt === null &&
    createConflictPrompt === null &&
    eachConflictPrompt === null &&
    zipDraft === null;

  function entryRows(): HTMLButtonElement[] {
    const list = entryListRef.current;
    return list ? Array.from(list.querySelectorAll<HTMLButtonElement>('.entry-row')) : [];
  }

  function focusEntryElement(row: HTMLButtonElement) {
    row.focus();
    if (typeof row.scrollIntoView === 'function') {
      row.scrollIntoView({ block: 'nearest' });
    }
  }

  function focusEntryRow(index: number) {
    const rows = entryRows();
    if (rows.length === 0) return;
    const clamped = Math.min(Math.max(index, 0), rows.length - 1);
    focusEntryElement(rows[clamped]);
  }

  useEffect(() => {
    if (!entryListFocusReady) return;
    const rows = entryRows();
    const wanted = pendingEntryFocusRef.current;
    pendingEntryFocusRef.current = null;
    if (rows.length === 0) return;
    const target =
      (wanted !== null && rows.find((row) => row.dataset.entryPath === wanted)) || rows[0];
    focusEntryElement(target);
  }, [entryListFocusReady, archiveFolderKey]);

  useEffect(() => {
    if (shortcutsOpen) {
      shortcutsWasOpenRef.current = true;
      return;
    }
    if (!shortcutsWasOpenRef.current) return;
    shortcutsWasOpenRef.current = false;
    titlebarMenuButtonRef.current?.focus();
  }, [shortcutsOpen]);

  useEffect(() => {
    function isEditable(node: EventTarget | null): boolean {
      if (!(node instanceof HTMLElement)) return false;
      if (node.isContentEditable) return true;
      return node.tagName === 'INPUT' || node.tagName === 'TEXTAREA' || node.tagName === 'SELECT';
    }

    function handleListKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (!entryListFocusReady) return;
      if (event.repeat && event.key === 'Enter') return;
      if (isEditable(event.target) || isEditable(document.activeElement)) return;
      const rows = entryRows();
      const activeIndex = rows.findIndex((row) => row === document.activeElement);
      const onRow = activeIndex >= 0;
      const emptyList = rows.length === 0;
      if (!onRow && !(emptyList && event.key === 'ArrowLeft')) return;
      switch (event.key) {
        case 'ArrowDown':
          event.preventDefault();
          focusEntryRow(activeIndex + 1);
          break;
        case 'ArrowUp':
          event.preventDefault();
          focusEntryRow(activeIndex - 1);
          break;
        case 'Enter': {
          const child = children[activeIndex];
          if (!child) return;
          event.preventDefault();
          handleEntryDoubleClick(child);
          break;
        }
        case 'ArrowRight': {
          const child = children[activeIndex];
          if (!child) return;
          event.preventDefault();
          if (child.isDir) handleEntryDoubleClick(child);
          break;
        }
        case 'ArrowLeft':
          event.preventDefault();
          goToParentFolder();
          break;
        default:
          break;
      }
    }

    window.addEventListener('keydown', handleListKeyDown);
    return () => window.removeEventListener('keydown', handleListKeyDown);
  });

  function showPasswordPrompt(prompt: PasswordPrompt, errorText: string | null) {
    setPasswordPrompt(prompt);
    setPasswordInput('');
    setPasswordError(errorText);
    setPasswordBusy(false);
  }

  function closePasswordPrompt() {
    setPasswordPrompt(null);
    setPasswordInput('');
    setPasswordError(null);
    setPasswordBusy(false);
  }

  function handlePasswordCancel() {
    const resolver = eachPasswordResolverRef.current;
    eachPasswordResolverRef.current = null;
    closePasswordPrompt();
    resolver?.(null);
  }

  function promptForEachPassword(errorText: string | null): Promise<string | null> {
    return new Promise((resolve) => {
      eachPasswordResolverRef.current = resolve;
      showPasswordPrompt({ kind: 'each' }, errorText);
    });
  }

  async function updateSettings(next: AppSettings) {
    const previous = settings;
    const normalized = normalizeSettings(next);
    // 자동 업데이트를 켜는 순간에는 저장이 끝난 뒤 확인 요청을 보내 백엔드가 이전 설정을 읽지 않게 한다.
    const waitForSave = normalized.autoUpdate && !previous.autoUpdate;
    if (!waitForSave) setSettings(normalized);
    try {
      const saved = await gateway.saveSettings(normalized);
      setSettings(normalizeSettings(saved));
    } catch (caught) {
      setSettings(previous);
      setError(errorMessage(caught, '설정을 저장하지 못했습니다.'));
    }
  }

  function switchWindowProfile(profile: WindowProfileKind): Promise<void> {
    const next = windowProfileQueueRef.current
      .catch(() => undefined)
      .then(() => gateway.switchWindowProfile(profile))
      .catch(() => undefined);
    windowProfileQueueRef.current = next;
    return next;
  }

  async function enterViewer(next: ViewerState) {
    if (viewerOpenRef.current) {
      if (viewerRef.current !== null) {
        setViewer(next);
      } else {
        viewerPendingRef.current = next;
      }
      return;
    }
    viewerOpenRef.current = true;
    viewerPendingRef.current = next;
    const token = ++profileTransitionRef.current;
    await switchWindowProfile('viewer');
    if (profileTransitionRef.current !== token || !viewerOpenRef.current) return;
    const pending = viewerPendingRef.current;
    viewerPendingRef.current = null;
    if (pending !== null) setViewer(pending);
  }

  async function leaveViewer() {
    if (!viewerOpenRef.current) return;
    viewerOpenRef.current = false;
    viewerPendingRef.current = null;
    const token = ++profileTransitionRef.current;
    if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
      try {
        await document.exitFullscreen();
      } catch {
        // 전체화면을 풀지 못해도 프로필을 복원한다.
      }
    }
    await switchWindowProfile('app');
    if (profileTransitionRef.current === token) setViewer(null);
  }

  async function handleOpenDefaultAppsSettings() {
    try {
      await gateway.openDefaultAppsSettings();
    } catch (caught) {
      setError(errorMessage(caught, 'Windows 기본 앱 설정을 열지 못했습니다.'));
    }
  }

  async function handleAssociationBannerClick() {
    if (!associationIssue || openingAssociation) return;
    setOpeningAssociation(true);
    try {
      await gateway.openWithForExtension(associationIssue);
    } catch (caught) {
      setError(errorMessage(caught, 'Windows 연결 앱 선택 창을 열지 못했습니다.'));
    } finally {
      setOpeningAssociation(false);
    }
  }

  async function handleInstallUpdate() {
    if (installingUpdate) return;
    setError(null);
    setInstallingUpdate(true);
    try {
      await gateway.installUpdate();
      setUpdateInfo(null);
    } catch (caught) {
      setError(
        errorMessage(caught, '새 버전을 설치하지 못했습니다. 잠시 후 다시 시도해 주세요.'),
      );
    } finally {
      setInstallingUpdate(false);
    }
  }

  function loadReadingPosition(path: string) {
    const token = ++readingPositionTokenRef.current;
    gateway
      .getReadingPosition(path)
      .then((position) => {
        if (archivePathRef.current === path && readingPositionTokenRef.current === token) {
          setReadingPosition(position);
        }
      })
      .catch(() => {
        if (archivePathRef.current === path && readingPositionTokenRef.current === token) {
          setReadingPosition(null);
        }
      });
  }

  function clearOpenedArchive() {
    archivePathRef.current = null;
    readingPositionTokenRef.current += 1;
    pendingEntryFocusRef.current = null;
    setArchive(null);
    setCompletion(null);
    setArchivePassword(null);
    setReadingPosition(null);
  }

  function beginArchiveLoad(): number {
    const token = ++archiveLoadTokenRef.current;
    setArchiveLoading(true);
    return token;
  }

  function isCurrentArchiveLoad(token: number): boolean {
    return token === archiveLoadTokenRef.current;
  }

  function endArchiveLoad(token: number): void {
    if (isCurrentArchiveLoad(token)) setArchiveLoading(false);
  }

  function applyOpenedArchive(path: string, entries: ArchiveEntry[], password: string | null) {
    archivePathRef.current = path;
    pendingEntryFocusRef.current = null;
    setArchive(createArchiveView(path, entries));
    setArchivePassword(password);
    setCompletion(null);
    setCreateCompletion(null);
    setDroppedArchives(null);
    setReadingPosition(null);
    loadReadingPosition(path);
  }

  async function openArchivePath(path: string) {
    const token = beginArchiveLoad();
    setError(null);
    setNotice(null);
    await leaveViewer();
    setScreen('main');
    setDroppedArchives(null);
    setEachView(null);
    try {
      const listing = await gateway.listArchive(path);
      if (!isCurrentArchiveLoad(token)) return;
      if (listing.passwordRequired) {
        clearOpenedArchive();
        showPasswordPrompt({ kind: 'open', path }, null);
        return;
      }
      applyOpenedArchive(path, listing.entries, null);
      closePasswordPrompt();
    } catch (caught) {
      if (!isCurrentArchiveLoad(token)) return;
      clearOpenedArchive();
      if (isPasswordError(caught)) {
        showPasswordPrompt(
          { kind: 'open', path },
          errorMessage(caught, '비밀번호를 입력해 주세요.'),
        );
        return;
      }
      setError(errorMessage(caught, '파일을 열지 못했습니다.'));
    } finally {
      endArchiveLoad(token);
    }
  }

  async function handleOpen() {
    setError(null);
    setNotice(null);
    await leaveViewer();
    setScreen('main');
    setDroppedArchives(null);
    setBusy(true);
    try {
      const picked = await gateway.pickArchive();
      if (picked === null) return;
      await openArchivePath(picked);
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
    if (prompt.kind === 'each') {
      const resolver = eachPasswordResolverRef.current;
      eachPasswordResolverRef.current = null;
      closePasswordPrompt();
      resolver?.(password);
      return;
    }
    setPasswordBusy(true);
    setPasswordError(null);
    try {
      if (prompt.kind === 'open') {
        const listing = await gateway.listArchive(prompt.path, password);
        applyOpenedArchive(prompt.path, listing.entries, password);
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

  function showCreateConflictPrompt(prompt: ConflictPrompt | null) {
    setCreateConflictPrompt(prompt);
    setResolvingCreateConflict(false);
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

  async function applyCreateCompletionAction(result: CreateResult) {
    if (result.status !== 'completed') {
      setCreateCompletion(result);
      return;
    }
    if (settings.completionAction === 'show_completion') {
      setCreateCompletion(result);
      return;
    }
    setCreateCompletion(null);
    if (settings.completionAction === 'open_folder') {
      try {
        await gateway.revealFolder(revealTargetForOutput(result.outputPath));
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

  async function startExtractionFor(
    archivePath: string,
    destination: string,
    entries: string[] | null,
    passwordOverride?: string | null,
  ) {
    if (job !== null) return;
    setError(null);
    setNotice(null);
    setCompletion(null);
    setCancelling(false);
    showConflictPrompt(null);
    const password = passwordOverride === undefined ? archivePassword : passwordOverride;
    const jobId = createJobId();
    setJob({ jobId });
    setProgress(initialProgress(jobId));
    try {
      const result = await gateway.extractArchive(
        { jobId, archivePath, destination, entries, password },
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

  async function startExtraction(
    destination: string,
    entries: string[] | null,
    passwordOverride?: string | null,
  ) {
    if (!archive || job !== null) return;
    await startExtractionFor(archive.path, destination, entries, passwordOverride);
  }

  async function handleResolveConflict(action: ConflictAction) {
    if (!job || !conflictPrompt || resolvingConflict) return;
    const prompt = conflictPrompt;
    const jobId = job.jobId;
    setResolvingConflict(true);
    setConflictPrompt(null);
    setApplyToAll(false);
    try {
      await gateway.resolveConflict(jobId, { action, applyAll: applyToAll });
      setResolvingConflict(false);
    } catch (caught) {
      setResolvingConflict(false);
      setConflictPrompt((current) => current ?? prompt);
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

  async function handleCreateReveal() {
    if (!createCompletion) return;
    try {
      await gateway.revealFolder(revealTargetForOutput(createCompletion.outputPath));
    } catch (caught) {
      setError(errorMessage(caught, '폴더를 열지 못했습니다.'));
    }
  }

  async function handleCancelCreate() {
    if (!createJob || createCancelling) return;
    setCreateCancelling(true);
    try {
      await gateway.cancelCreate(createJob.jobId);
    } catch (caught) {
      setCreateCancelling(false);
      setError(errorMessage(caught, '취소하지 못했습니다.'));
    }
  }

  async function handleResolveCreateConflict(action: ConflictAction) {
    if (!createJob || !createConflictPrompt || resolvingCreateConflict) return;
    const prompt = createConflictPrompt;
    const jobId = createJob.jobId;
    setResolvingCreateConflict(true);
    setCreateConflictPrompt(null);
    try {
      await gateway.resolveConflict(jobId, { action, applyAll: false });
      setResolvingCreateConflict(false);
    } catch (caught) {
      setResolvingCreateConflict(false);
      setCreateConflictPrompt((current) => current ?? prompt);
      setError(errorMessage(caught, '충돌 처리 방법을 적용하지 못했습니다.'));
    }
  }

  async function startCreateZip(request: CreateZipRequest) {
    if (createJob !== null) return;
    setError(null);
    setNotice(null);
    setCreateCompletion(null);
    setCreateCancelling(false);
    showCreateConflictPrompt(null);
    setCreateJob({ jobId: request.jobId });
    setCreateProgress(initialProgress(request.jobId));
    try {
      const result = await gateway.createZip(
        request,
        (update) => setCreateProgress(update),
        (prompt) => showCreateConflictPrompt(prompt),
      );
      setCreateJob(null);
      setCreateProgress(null);
      await applyCreateCompletionAction(result);
    } catch (caught) {
      setCreateJob(null);
      setCreateProgress(null);
      setError(errorMessage(caught, '압축하기를 완료하지 못했습니다.'));
    } finally {
      showCreateConflictPrompt(null);
    }
  }

  async function openZipDialog(
    sources: string[],
    parentDir: string,
    defaultName: string,
    preserveDraft = false,
  ) {
    await leaveViewer();
    setZipDraft({ sources, parentDir, initialName: defaultName });
    if (!preserveDraft) {
      setZipName(defaultName);
      setZipPassword('');
      setZipPasswordConfirm('');
      setZipSplitChoice('none');
      setZipSplitCustom('');
    }
    setZipError(null);
    setScreen('main');
    setDroppedArchives(null);
    setEachView(null);
  }

  async function openZipDialogForInfos(infos: PathInfo[]) {
    if (infos.length === 0) return;
    const target = zipDialogTargetForInfos(infos);
    await openZipDialog(target.sources, target.parentDir, target.defaultName);
  }

  function dedupePaths(paths: string[]): string[] {
    const seen = new Set<string>();
    return paths.filter((path) => {
      const key = path.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function scheduleLaunchBatch() {
    if (launchBufferTimerRef.current !== null) {
      window.clearTimeout(launchBufferTimerRef.current);
    }
    launchBufferTimerRef.current = window.setTimeout(() => {
      launchBufferTimerRef.current = null;
      launchFlushRef.current();
    }, LAUNCH_BATCH_MS);
  }

  async function openZipDialogForSources(paths: string[]) {
    if (job !== null || createJob !== null || eachRunningRef.current) {
      setError('다른 작업이 진행 중입니다.');
      return;
    }
    setError(null);
    setNotice(null);
    try {
      const combined =
        zipDraft !== null ? dedupePaths([...zipDraft.sources, ...paths]) : dedupePaths(paths);
      const infos = await gateway.inspectPaths(combined);
      if (infos.length === 0) return;
      const target = zipDialogTargetForInfos(infos);
      if (zipDraft !== null) {
        const previousDraft = zipDraft;
        await openZipDialog(target.sources, target.parentDir, target.defaultName, true);
        if (zipName === previousDraft.initialName) setZipName(target.defaultName);
      } else {
        await openZipDialog(target.sources, target.parentDir, target.defaultName);
      }
    } catch (caught) {
      setError(errorMessage(caught, '항목을 읽지 못했습니다.'));
    }
  }

  async function handleDroppedPaths(paths: string[]) {
    if (paths.length === 0) return;
    if (job !== null || createJob !== null || eachRunningRef.current) {
      setError('다른 작업이 진행 중입니다.');
      return;
    }
    setError(null);
    setNotice(null);
    try {
      const infos = await gateway.inspectPaths(paths);
      if (infos.length === 0) return;
      const allArchives = infos.every((info) => !info.isDir && isArchiveName(info.name));
      if (allArchives) {
        if (infos.length === 1) {
          await openArchivePath(infos[0].path);
        } else {
          await leaveViewer();
          setScreen('main');
          setDroppedArchives(infos.map((info) => info.path));
          setEachView(null);
        }
        return;
      }
      await openZipDialogForInfos(infos);
    } catch (caught) {
      setError(errorMessage(caught, '끌어다 놓은 항목을 읽지 못했습니다.'));
    }
  }

  async function handlePickFolderForZip() {
    if (job !== null || createJob !== null || eachRunningRef.current) return;
    setError(null);
    setNotice(null);
    try {
      const folder = await gateway.pickFolder();
      if (folder === null) return;
      await handleDroppedPaths([folder]);
    } catch (caught) {
      setError(errorMessage(caught, '폴더를 선택하지 못했습니다.'));
    }
  }

  async function handleLaunchOpen(paths: string[]) {
    if (paths.length === 0) return;
    if (job !== null || createJob !== null || eachRunningRef.current) {
      setError('다른 작업이 진행 중입니다.');
      return;
    }
    if (paths.length === 1) {
      await openArchivePath(paths[0]);
      return;
    }
    setError(null);
    setNotice(null);
    await leaveViewer();
    setScreen('main');
    setEachView(null);
    setDroppedArchives(paths);
  }

  async function handleLaunchExtract(path: string, destination: string) {
    if (job !== null || createJob !== null || eachRunningRef.current) {
      setError('다른 작업이 진행 중입니다.');
      return;
    }
    setError(null);
    setNotice(null);
    await leaveViewer();
    setScreen('main');
    setDroppedArchives(null);
    setEachView(null);
    setCreateCompletion(null);
    const token = beginArchiveLoad();
    let entries: ArchiveEntry[] = [];
    try {
      const listing = await gateway.listArchive(path);
      if (!listing.passwordRequired) entries = listing.entries;
    } catch {
      // 풀기에서 구체적인 오류를 보여 준다.
    } finally {
      endArchiveLoad(token);
    }
    if (!isCurrentArchiveLoad(token)) return;
    archivePathRef.current = path;
    readingPositionTokenRef.current += 1;
    setArchive(createArchiveView(path, entries));
    setArchivePassword(null);
    setCompletion(null);
    setReadingPosition(null);
    await startExtractionFor(path, destination, null, null);
  }

  async function runEachExtraction(paths: string[]) {
    if (job !== null || createJob !== null || zipDraft !== null) {
      setError('다른 작업이 진행 중입니다.');
      return;
    }
    if (eachRunningRef.current) {
      eachInboxRef.current.push(...paths);
      return;
    }
    const previousResults: EachExtractItem[] =
      eachView !== null &&
      eachView.done &&
      Date.now() - eachCompletedAtRef.current <= 3000
        ? eachView.items.map((item) => ({ ...item }))
        : [];
    const previousKeys = new Set(
      previousResults.map((item) => item.archivePath.toLowerCase()),
    );
    const unique = dedupePaths(paths).filter((path) => !previousKeys.has(path.toLowerCase()));
    if (unique.length === 0) return;

    eachRunningRef.current = true;
    eachInboxRef.current = [];
    eachCancelRequestedRef.current = false;
    eachBatchConflictRef.current = null;
    setError(null);
    setNotice(null);
    await leaveViewer();
    setScreen('main');
    setDroppedArchives(null);
    setCompletion(null);
    setCreateCompletion(null);
    archivePathRef.current = null;
    readingPositionTokenRef.current += 1;
    setArchive(null);
    setArchivePassword(null);
    setReadingPosition(null);

    const startIndex = previousResults.length;
    const results: EachExtractItem[] = [
      ...previousResults,
      ...unique.map((path) => ({
        archivePath: path,
        destination: defaultExtractDestination(path),
        status: 'pending' as const,
        extractedCount: 0,
        error: null,
      })),
    ];
    setEachView({
      items: results.map((item) => ({ ...item })),
      activeIndex: startIndex,
      progress: null,
      cancelling: false,
      done: false,
    });

    let stopRemaining = false;
    const appendInboxItems = () => {
      if (eachInboxRef.current.length === 0) return;
      const incoming = dedupePaths(eachInboxRef.current);
      eachInboxRef.current = [];
      const known = new Set(results.map((entry) => entry.archivePath.toLowerCase()));
      let added = false;
      for (const path of incoming) {
        const key = path.toLowerCase();
        if (known.has(key)) continue;
        known.add(key);
        results.push({
          archivePath: path,
          destination: defaultExtractDestination(path),
          status: 'pending',
          extractedCount: 0,
          error: null,
        });
        added = true;
      }
      if (added) {
        setEachView((current) =>
          current && !current.done
            ? { ...current, items: results.map((entry) => ({ ...entry })) }
            : current,
        );
      }
    };
    try {
      let index = startIndex;
      while (true) {
        appendInboxItems();
        if (index >= results.length) break;
        if (stopRemaining || eachCancelRequestedRef.current) {
          for (let rest = index; rest < results.length; rest += 1) {
            if (results[rest].status === 'pending') results[rest].status = 'cancelled';
          }
          break;
        }
        const item = results[index];
        const jobId = createJobId();
        eachJobIdRef.current = jobId;
        setEachView({
          items: results.map((entry) => ({ ...entry })),
          activeIndex: index,
          progress: initialProgress(jobId),
          cancelling: false,
          done: false,
        });

        let password: string | null = null;
        let outcome: EachExtractItem | null = null;
        while (outcome === null) {
          try {
            const result = await gateway.extractArchive(
              {
                jobId,
                archivePath: item.archivePath,
                destination: item.destination,
                entries: null,
                password,
              },
              (update) => {
                if (update.jobId === jobId) {
                  setEachView((current) =>
                    current && !current.done ? { ...current, progress: update } : current,
                  );
                }
              },
              (prompt) => {
                const batchAction = eachBatchConflictRef.current;
                if (batchAction !== null) {
                  void gateway
                    .resolveConflict(jobId, { action: batchAction, applyAll: true })
                    .catch(() => {
                      setEachApplyToAll(false);
                      setResolvingEachConflict(false);
                      setEachConflictPrompt(prompt);
                    });
                  return;
                }
                setEachApplyToAll(false);
                setResolvingEachConflict(false);
                setEachConflictPrompt(prompt);
              },
            );
            setEachConflictPrompt(null);
            if (result.status === 'completed') {
              outcome = {
                ...item,
                status: 'completed',
                extractedCount: result.extractedCount,
                error: null,
              };
            } else if (result.status === 'cancelled') {
              outcome = {
                ...item,
                status: 'cancelled',
                extractedCount: result.extractedCount,
                error: null,
              };
              stopRemaining = true;
            } else {
              outcome = {
                ...item,
                status: 'failed',
                extractedCount: result.extractedCount,
                error: result.error ?? { code: 'unknown', message: '풀지 못했습니다.' },
              };
            }
          } catch (caught) {
            setEachConflictPrompt(null);
            if (isPasswordError(caught)) {
              const entered = await promptForEachPassword(
                errorMessage(caught, '비밀번호를 입력해 주세요.'),
              );
              if (entered === null) {
                outcome = { ...item, status: 'cancelled', extractedCount: 0, error: null };
                stopRemaining = true;
                break;
              }
              password = entered;
              continue;
            }
            outcome = {
              ...item,
              status: 'failed',
              extractedCount: 0,
              error:
                caught instanceof ArchiveError
                  ? { code: caught.code, message: caught.message }
                  : { code: 'unknown', message: errorMessage(caught, '풀지 못했습니다.') },
            };
          }
        }
        results[index] = outcome ?? {
          ...item,
          status: 'failed',
          extractedCount: 0,
          error: { code: 'unknown', message: '풀지 못했습니다.' },
        };
        eachJobIdRef.current = null;
        setEachConflictPrompt(null);
        setEachView({
          items: results.map((entry) => ({ ...entry })),
          activeIndex: index,
          progress: null,
          cancelling: false,
          done: false,
        });
        index += 1;
      }
    } finally {
      eachRunningRef.current = false;
      eachInboxRef.current = [];
      eachJobIdRef.current = null;
      eachCompletedAtRef.current = Date.now();
      setEachConflictPrompt(null);
      setResolvingEachConflict(false);
      for (const entry of results) {
        if (entry.status === 'pending') entry.status = 'cancelled';
      }
      setEachView({
        items: results.map((entry) => ({ ...entry })),
        activeIndex: null,
        progress: null,
        cancelling: false,
        done: true,
      });
    }

    const hasProblem = results.some(
      (item) => item.status === 'failed' || item.status === 'cancelled',
    );
    if (!hasProblem) {
      if (settings.completionAction === 'open_folder') {
        setEachView(null);
        try {
          await gateway.revealFolder(extractHereDestination(unique[0]));
        } catch (caught) {
          setError(errorMessage(caught, '폴더를 열지 못했습니다.'));
        }
        return;
      }
      if (settings.completionAction === 'close_silently') {
        setEachView(null);
        try {
          await gateway.closeWindow();
        } catch (caught) {
          setError(errorMessage(caught, '창을 닫지 못했습니다.'));
        }
      }
    }
  }

  async function handleCancelEach() {
    if (!eachView || eachView.done) return;
    eachCancelRequestedRef.current = true;
    setEachView((current) => (current ? { ...current, cancelling: true } : current));
    const jobId = eachJobIdRef.current;
    if (jobId === null) return;
    try {
      await gateway.cancelExtract(jobId);
    } catch (caught) {
      setEachView((current) => (current ? { ...current, cancelling: false } : current));
      setError(errorMessage(caught, '취소하지 못했습니다.'));
    }
  }

  async function handleResolveEachConflict(action: ConflictAction) {
    const jobId = eachJobIdRef.current;
    if (jobId === null || !eachConflictPrompt || resolvingEachConflict) return;
    const prompt = eachConflictPrompt;
    const applyAll = eachApplyToAll;
    if (applyAll) eachBatchConflictRef.current = action;
    setResolvingEachConflict(true);
    setEachConflictPrompt(null);
    setEachApplyToAll(false);
    try {
      await gateway.resolveConflict(jobId, { action, applyAll });
      setResolvingEachConflict(false);
    } catch (caught) {
      if (applyAll) eachBatchConflictRef.current = null;
      setResolvingEachConflict(false);
      setEachConflictPrompt((current) => current ?? prompt);
      setError(errorMessage(caught, '충돌 처리 방법을 적용하지 못했습니다.'));
    }
  }

  async function handleEachReveal() {
    if (!eachView || eachView.items.length === 0) return;
    try {
      await gateway.revealFolder(extractHereDestination(eachView.items[0].archivePath));
    } catch (caught) {
      setError(errorMessage(caught, '폴더를 열지 못했습니다.'));
    }
  }

  dropHandlerRef.current = (paths) => {
    void handleDroppedPaths(paths);
  };

  launchFlushRef.current = () => {
    const createPaths = dedupePaths(createZipBufferRef.current);
    createZipBufferRef.current = [];
    const eachPaths = dedupePaths(extractEachBufferRef.current);
    extractEachBufferRef.current = [];
    if (createPaths.length > 0) {
      if (eachPaths.length > 0) {
        extractEachBufferRef.current.push(...eachPaths);
        scheduleLaunchBatch();
      }
      void openZipDialogForSources(createPaths);
    } else if (eachPaths.length > 0) {
      void runEachExtraction(eachPaths);
    }
  };

  launchHandlerRef.current = (requests) => {
    for (const request of requests) {
      if (request.action === 'create_zip') {
        createZipBufferRef.current.push(...request.paths);
        scheduleLaunchBatch();
      } else if (request.action === 'extract_each') {
        extractEachBufferRef.current.push(...request.paths);
        scheduleLaunchBatch();
      } else if (request.action === 'open') {
        void handleLaunchOpen(request.paths);
      } else if (request.action === 'extract_here' && request.paths[0]) {
        void handleLaunchExtract(request.paths[0], extractHereDestination(request.paths[0]));
      }
    }
  };

  function closeZipDialog() {
    setZipDraft(null);
    setZipName('');
    setZipPassword('');
    setZipPasswordConfirm('');
    setZipSplitChoice('none');
    setZipSplitCustom('');
    setZipError(null);
  }

  async function handleZipSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!zipDraft) return;
    const validation = validateZipDialogInput(zipName, zipPassword, zipPasswordConfirm);
    if (!validation.ok) {
      setZipError(validation.error);
      return;
    }
    const splitValidation = validateZipSplitInput(zipSplitChoice, zipSplitCustom);
    if (!splitValidation.ok) {
      setZipError(splitValidation.error);
      return;
    }
    const outputPath = joinPath(zipDraft.parentDir, validation.finalName);
    const request: CreateZipRequest = {
      jobId: createJobId(),
      outputPath,
      sources: [...zipDraft.sources],
      password: zipPassword.length > 0 ? zipPassword : null,
      splitSizeBytes: splitValidation.splitSizeBytes,
    };
    closeZipDialog();
    await startCreateZip(request);
  }

  function handleContinueReading() {
    if (!archive || !continueTarget) return;
    setNotice(null);
    setError(null);
    void enterViewer({ images: continueTarget.images, startIndex: continueTarget.startIndex });
  }

  function handleViewerPositionChange(position: ReadingPosition) {
    if (!archive) return;
    readingPositionTokenRef.current += 1;
    setReadingPosition(position);
    gateway.saveReadingPosition(archive.path, position).catch(() => undefined);
  }

  function enterFolder(child: FolderChild) {
    if (!archive) return;
    pendingEntryFocusRef.current = null;
    setArchive({
      ...archive,
      currentDir: [...archive.currentDir, child.name],
      selectedPaths: [],
    });
  }

  function goToParentFolder() {
    if (!archive || archive.currentDir.length === 0) return;
    const folderName = archive.currentDir[archive.currentDir.length - 1];
    const parentDir = archive.currentDir.slice(0, -1);
    const parentPrefix = parentDir.join('/');
    pendingEntryFocusRef.current = parentPrefix ? `${parentPrefix}/${folderName}` : folderName;
    setArchive({
      ...archive,
      currentDir: parentDir,
      selectedPaths: [],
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
    const images = collectAllImages(archive.entries);
    const foundIndex = images.findIndex((item) => item.path === child.path);
    if (foundIndex < 0) return;
    setNotice(null);
    setError(null);
    void enterViewer({ images, startIndex: foundIndex });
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
    pendingEntryFocusRef.current = null;
    setArchive({
      ...archive,
      currentDir: archive.currentDir.slice(0, depth),
      selectedPaths: [],
    });
  }

  async function handleOpenSettingsFromMenu() {
    setMenuOpen(false);
    await leaveViewer();
    setSettingsTab('general');
    setScreen('settings');
    setNotice(null);
  }

  function handleOpenShortcutsFromMenu() {
    setMenuOpen(false);
    setShortcutsOpen(true);
  }

  function closeShortcuts() {
    setShortcutsOpen(false);
  }

  function handleOpenFileFromMenu() {
    setMenuOpen(false);
    void handleOpen();
  }

  function handleWindowMinimize() {
    void gateway.minimizeWindow().catch(() => undefined);
  }

  function handleWindowMaximize() {
    void gateway.toggleMaximizeWindow().catch(() => undefined);
  }

  function handleWindowClose() {
    void gateway.closeWindow().catch(() => undefined);
  }

  function handleTitlebarMouseDown(event: React.MouseEvent<HTMLElement>) {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest('button, .titlebar-menu')) return;
    if (event.detail === 2) {
      void gateway.toggleMaximizeWindow().catch(() => undefined);
    } else {
      void gateway.startDraggingWindow().catch(() => undefined);
    }
  }

  const createProgressContent =
    createJob !== null ? (
      <section className="status-card" aria-label="압축하기 진행">
        <h1>압축하기 진행 중</h1>
        <ProgressMeter progress={createProgress} barLabel="압축하기 진행률" />
        <button
          type="button"
          className="secondary-button"
          onClick={handleCancelCreate}
          disabled={createCancelling}
        >
          {createCancelling ? '취소 중…' : '취소'}
        </button>
      </section>
    ) : createCompletion !== null ? (
      <section className="status-card" aria-label="압축하기 결과">
        <h1>{createCompletion.status === 'completed' ? '압축하기 완료' : '압축하기 중단됨'}</h1>
        {createCompletion.status === 'completed' ? (
          <p>{createCompletion.addedCount}개 항목을 압축했습니다.</p>
        ) : createCompletion.status === 'cancelled' ? (
          <p>중단됨: ZIP 파일이 저장되지 않았습니다.</p>
        ) : (
          <p>압축하기를 완료하지 못했습니다.</p>
        )}
        {createCompletion.status === 'failed' && createCompletion.error && (
          <p className="completion-error" role="alert">
            {createCompletion.error.message}
          </p>
        )}
        <p className="completion-destination">위치: {createCompletion.outputPath}</p>
        <div className="status-actions">
          <button type="button" className="primary-button" onClick={handleCreateReveal}>
            <Icon icon={FolderOpen} />
            폴더 열기
          </button>
          <button
            type="button"
            className="secondary-button"
            onClick={() => setCreateCompletion(null)}
          >
            목록으로
          </button>
        </div>
      </section>
    ) : null;

  const eachContent =
    eachView !== null ? (
      eachView.done ? (
        (() => {
          const failedCount = eachView.items.filter((item) => item.status === 'failed').length;
          const cancelledCount = eachView.items.filter((item) => item.status === 'cancelled').length;
          const completedCount = eachView.items.filter((item) => item.status === 'completed').length;
          return (
            <section className="status-card" aria-label="파일명 폴더에 풀기 결과">
              <h1>
                {failedCount > 0 || cancelledCount > 0 ? '파일명 폴더에 풀기 결과' : '파일명 폴더에 풀기 완료'}
              </h1>
              <p>
                성공 {completedCount}개
                {failedCount > 0 ? ` · 실패 ${failedCount}개` : ''}
                {cancelledCount > 0 ? ` · 취소 ${cancelledCount}개` : ''}
              </p>
              <ul className="each-result-list" aria-label="파일명 폴더에 풀기 항목">
                {eachView.items.map((item) => (
                  <li
                    key={item.archivePath}
                    className="each-result-item"
                    data-status={item.status}
                  >
                    <span className="each-result-name">
                      {archiveDisplayName(item.archivePath)}
                    </span>
                    <span className="each-result-status">
                      {item.status === 'completed'
                        ? `완료: ${item.extractedCount}개 항목`
                        : item.status === 'failed'
                          ? `실패: ${item.error?.message ?? '풀지 못했습니다.'}`
                          : item.status === 'cancelled'
                            ? item.extractedCount > 0
                              ? `취소됨: 이미 ${item.extractedCount}개 풀림`
                              : '취소됨'
                            : '대기 중'}
                    </span>
                  </li>
                ))}
              </ul>
              <div className="status-actions">
                <button type="button" className="primary-button" onClick={handleEachReveal}>
                  <Icon icon={FolderOpen} />
                  폴더 열기
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => {
                    eachCompletedAtRef.current = 0;
                    setEachView(null);
                  }}
                >
                  목록으로
                </button>
              </div>
            </section>
          );
        })()
      ) : (
        <section className="status-card" aria-label="파일명 폴더에 풀기 진행">
          <h1>파일명 폴더에 풀기 중</h1>
          <p className="progress-count">
            {eachView.activeIndex !== null
              ? `${eachView.activeIndex + 1} / ${eachView.items.length}`
              : '준비 중…'}
          </p>
          {eachView.activeIndex !== null && eachView.items[eachView.activeIndex] && (
            <p className="progress-entry">
              {archiveDisplayName(eachView.items[eachView.activeIndex].archivePath)}
            </p>
          )}
          <ProgressMeter
            progress={eachView.progress}
            barLabel="파일명 폴더에 풀기 진행률"
          />
          <button
            type="button"
            className="secondary-button"
            onClick={() => void handleCancelEach()}
            disabled={eachView.cancelling}
          >
            {eachView.cancelling ? '취소 중…' : '취소'}
          </button>
        </section>
      )
    ) : null;

  const droppedArchivesContent =
    droppedArchives !== null ? (
      <section className="panel selection-panel" aria-label="압축 파일 선택">
        <div className="selection-header">
          <div>
            <h1>압축 파일 선택</h1>
            <p>여러 압축 파일 중 열 파일을 골라 주세요.</p>
          </div>
          <button
            type="button"
            className="secondary-button"
            onClick={() => setDroppedArchives(null)}
          >
            취소
          </button>
        </div>
        <ul className="entry-list" aria-label="끌어다 놓은 압축 파일 목록">
          {droppedArchives.map((path) => (
            <li key={path} className="entry-item">
              <button
                type="button"
                className="entry-row"
                aria-label={archiveDisplayName(path)}
                onClick={() => void openArchivePath(path)}
              >
                <span className="entry-icon" aria-hidden="true">
                  <Icon icon={File} />
                </span>
                <span className="entry-name">{archiveDisplayName(path)}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    ) : null;

  const archiveContent = archive ? (
    job !== null ? (
      <>
        <section className="status-card" aria-label="풀기 진행">
          <h1>푸는 중</h1>
          <ProgressMeter progress={progress} barLabel="풀기 진행률" />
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
            <Icon icon={FolderOpen} />
            폴더 열기
          </button>
          <button type="button" className="secondary-button" onClick={() => setCompletion(null)}>
            목록으로
          </button>
        </div>
      </section>
    ) : (
      <section className="archive-section" aria-label="압축 파일 목록">
        <div className="action-bar">
          {archive.currentDir.length > 0 && (
            <nav className="path-bar" aria-label="현재 경로">
              <button
                type="button"
                className="path-root"
                onClick={() => goToDir(0)}
                aria-label="압축 파일 루트"
              >
                <Icon icon={Home} size={16} />
              </button>
              {archive.currentDir.map((segment, index) => (
                <Fragment key={`${segment}-${index}`}>
                  <span className="path-sep" aria-hidden="true">
                    <Icon icon={ChevronRight} size={16} />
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
          )}
          <div className="action-bar-actions">
            <div
              className="selection-actions"
              data-visible={archive.selectedPaths.length > 0 ? 'true' : 'false'}
              aria-hidden={archive.selectedPaths.length === 0}
            >
              <button
                type="button"
                className="secondary-button selection-action"
                disabled={archive.selectedPaths.length === 0}
                tabIndex={archive.selectedPaths.length > 0 ? 0 : -1}
                onClick={() => void handleExtractSelected()}
              >
                선택 항목 풀기
              </button>
              <button
                type="button"
                className="secondary-button selection-action"
                disabled={archive.selectedPaths.length === 0}
                tabIndex={archive.selectedPaths.length > 0 ? 0 : -1}
                onClick={() => void handleExtractToFolder()}
              >
                다른 폴더에 풀기
              </button>
            </div>
            {continueTarget !== null && archiveHasImages && (
              <button
                type="button"
                className="secondary-button continue-button"
                onClick={handleContinueReading}
              >
                이어서 보기 ({continueTarget.page}쪽)
              </button>
            )}
            <button type="button" className="primary-button" onClick={handleExtractAll}>
              전체 풀기
            </button>
          </div>
        </div>

        <div className="panel archive-panel">
          {children.length === 0 ? (
            <div className="empty-state">
              <Icon icon={FolderOpen} />
              <span>이 폴더는 비어 있습니다.</span>
            </div>
          ) : (
            <>
              <div className="entry-header" aria-hidden="true">
                <span>이름</span>
                <span>크기</span>
                <span>종류</span>
              </div>
              <ul ref={entryListRef} className="entry-list" aria-label="압축 파일 항목">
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
                      data-entry-path={child.path}
                      aria-label={child.name}
                      onDoubleClick={() => handleEntryDoubleClick(child)}
                    >
                      <span className="entry-name-cell">
                        <span className="entry-icon" aria-hidden="true">
                          {child.isDir ? (
                            <Icon icon={Folder} />
                          ) : (
                            <Icon icon={File} />
                          )}
                        </span>
                        <span className="entry-name">{child.name}</span>
                      </span>
                      {!child.isDir ? (
                        <span className="entry-meta">{formatSize(child.size)}</span>
                      ) : (
                        <span className="entry-meta" aria-hidden="true" />
                      )}
                      <span className="entry-kind">{entryKindLabel(child)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </section>
    )
  ) : (
    <section className="home-card" aria-label="시작">
      <h1>압축 파일 열기</h1>
      <p>컴퓨터에서 압축 파일을 골라 안에 든 항목을 확인하세요.</p>
      <div className="home-actions">
        <button type="button" className="primary-button" onClick={handleOpen} disabled={busy}>
          {busy ? '여는 중…' : '압축 파일 열기'}
        </button>
        <button
          type="button"
          className="secondary-button"
          onClick={() => void handlePickFolderForZip()}
          disabled={busy || createJob !== null || eachInProgress}
        >
          ZIP으로 압축하기
        </button>
      </div>
    </section>
  );

  const mainContent =
    eachView !== null
      ? eachContent
      : droppedArchivesContent !== null
        ? droppedArchivesContent
        : createJob !== null || createCompletion !== null
          ? createProgressContent
          : archiveLoading || (!launchChecked && archive === null)
            ? <LoadingCard />
            : archiveContent;

  const settingsContent = (
    <section className="settings-card" aria-label="설정">
      <div className="settings-header">
        <h1>설정</h1>
        <button type="button" className="secondary-button" onClick={() => setScreen('main')}>
          뒤로
        </button>
      </div>
      <div className="settings-tabs" role="tablist" aria-label="설정 구분">
        {SETTINGS_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`settings-tab-${tab.id}`}
            className="settings-tab"
            aria-selected={settingsTab === tab.id}
            aria-controls={`settings-panel-${tab.id}`}
            tabIndex={settingsTab === tab.id ? 0 : -1}
            onClick={() => setSettingsTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {settingsTab === 'general' && (
        <div
          className="settings-panel"
          role="tabpanel"
          id="settings-panel-general"
          aria-labelledby="settings-tab-general"
        >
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
            <legend>자동 업데이트</legend>
            <div className="settings-options">
              <label className="settings-option">
                <input
                  type="checkbox"
                  checked={settings.autoUpdate}
                  onChange={(event) =>
                    void updateSettings({ ...settings, autoUpdate: event.target.checked })
                  }
                />
                <span>자동 업데이트 확인</span>
              </label>
            </div>
            <p className="settings-hint">앱을 켤 때 새 버전이 있는지 조용히 확인합니다.</p>
          </fieldset>
          <fieldset className="settings-group">
            <legend>파일 연결</legend>
            <div className="settings-options">
              <label className="settings-option">
                <input
                  type="checkbox"
                  checked={settings.fileAssociation}
                  onChange={(event) =>
                    void updateSettings({ ...settings, fileAssociation: event.target.checked })
                  }
                />
                <span>지원하는 압축 파일을 Doleun_Zip과 연결</span>
              </label>
            </div>
            <p className="settings-hint">
              Windows 10/11에서는 기본 앱을 사용자가 직접 골라야 합니다. 압축 파일을 더블클릭했을
              때 다른 앱이 열리면 여기서 Doleun_Zip을 기본으로 선택해 주세요.
            </p>
            <button
              type="button"
              className="secondary-button"
              onClick={() => void handleOpenDefaultAppsSettings()}
            >
              Windows 기본 앱 설정 열기
            </button>
          </fieldset>
        </div>
      )}
      {settingsTab === 'archive' && (
        <div
          className="settings-panel"
          role="tabpanel"
          id="settings-panel-archive"
          aria-labelledby="settings-tab-archive"
        >
          <fieldset className="settings-group">
            <legend>작업 완료 동작</legend>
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
            <p className="settings-hint">
              풀기와 압축하기가 끝났을 때 결과를 어떻게 처리할지 정합니다.
            </p>
          </fieldset>
        </div>
      )}
      {settingsTab === 'viewer' && (
        <div
          className="settings-panel"
          role="tabpanel"
          id="settings-panel-viewer"
          aria-labelledby="settings-tab-viewer"
        >
          <fieldset className="settings-group">
            <legend>기본 보기 방식</legend>
            <div className="settings-options">
              {VIEWER_MODE_OPTIONS.map((option) => (
                <label key={option.value} className="settings-option">
                  <input
                    type="radio"
                    name="default-view-mode"
                    value={option.value}
                    checked={settings.defaultViewMode === option.value}
                    onChange={() =>
                      void updateSettings({ ...settings, defaultViewMode: option.value })
                    }
                  />
                  <span>{option.label}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="settings-group">
            <legend>기본 화면 맞춤</legend>
            <div className="settings-options">
              {VIEWER_FIT_MODE_OPTIONS.map((option) => (
                <label key={option.value} className="settings-option">
                  <input
                    type="radio"
                    name="default-fit-mode"
                    value={option.value}
                    checked={settings.defaultFitMode === option.value}
                    onChange={() =>
                      void updateSettings({ ...settings, defaultFitMode: option.value })
                    }
                  />
                  <span>{option.label}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="settings-group">
            <legend>두 장 보기 방향</legend>
            <div className="settings-options">
              {DOUBLE_PAGE_DIRECTION_OPTIONS.map((option) => (
                <label key={option.value} className="settings-option">
                  <input
                    type="radio"
                    name="double-page-direction"
                    value={option.value}
                    checked={settings.doublePageDirection === option.value}
                    onChange={() =>
                      void updateSettings({ ...settings, doublePageDirection: option.value })
                    }
                  />
                  <span>{option.label}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="settings-group">
            <legend>전체화면으로 열기</legend>
            <div className="settings-options">
              <label className="settings-option">
                <input
                  type="checkbox"
                  checked={settings.openViewerFullscreen}
                  onChange={(event) =>
                    void updateSettings({ ...settings, openViewerFullscreen: event.target.checked })
                  }
                />
                <span>뷰어를 전체화면으로 열기</span>
              </label>
            </div>
          </fieldset>
          <fieldset className="settings-group">
            <legend>확대·회전 유지</legend>
            <div className="settings-options">
              <label className="settings-option">
                <input
                  type="checkbox"
                  checked={settings.keepZoomRotationOnPageTurn}
                  onChange={(event) =>
                    void updateSettings({
                      ...settings,
                      keepZoomRotationOnPageTurn: event.target.checked,
                    })
                  }
                />
                <span>페이지를 넘길 때 확대·회전 유지</span>
              </label>
            </div>
          </fieldset>
          <p className="settings-hint">바꾼 값은 다음에 뷰어를 열 때부터 적용됩니다.</p>
        </div>
      )}
    </section>
  );

  const showTitlebarMenu = archive !== null || screen !== 'settings';
  const titlebar = (
    <header className="titlebar" onMouseDown={handleTitlebarMouseDown}>
      <div className="titlebar-left">
        {showTitlebarMenu ? (
          <button
            ref={titlebarMenuButtonRef}
            type="button"
            className="titlebar-menu-button"
            aria-label="메뉴"
            aria-haspopup="menu"
            aria-controls="titlebar-menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((open) => !open)}
          >
            <Icon icon={Menu} />
          </button>
        ) : (
          <span className="titlebar-menu-spacer" aria-hidden="true" />
        )}
        <span className="brand">Doleun_Zip</span>
      </div>
      <div className="titlebar-center">
        {archive !== null && (
          <h1 className="titlebar-filename" title={archiveName ?? undefined}>
            {archiveName}
          </h1>
        )}
      </div>
      <div className="titlebar-right">
        <button
          type="button"
          className="window-button"
          aria-label="최소화"
          onClick={handleWindowMinimize}
        >
          <Icon icon={Minus} />
        </button>
        <button
          type="button"
          className="window-button"
          aria-label="최대화"
          onClick={handleWindowMaximize}
        >
          <Icon icon={Square} />
        </button>
        <button
          type="button"
          className="window-button close"
          aria-label="닫기"
          onClick={handleWindowClose}
        >
          <Icon icon={X} />
        </button>
      </div>
      {menuOpen && (
        <div className="titlebar-menu" id="titlebar-menu" role="menu" ref={titlebarMenuRef}>
          {archive !== null && (
            <button
              type="button"
              role="menuitem"
              className="titlebar-menu-item"
              onClick={handleOpenFileFromMenu}
              disabled={busy || job !== null || createJob !== null || eachInProgress}
            >
              다른 파일 열기
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            className="titlebar-menu-item"
            onClick={handleOpenShortcutsFromMenu}
          >
            <Icon icon={Keyboard} />
            단축키
          </button>
          {screen !== 'settings' && (
            <button
              type="button"
              role="menuitem"
              className="titlebar-menu-item"
              onClick={handleOpenSettingsFromMenu}
              disabled={job !== null || createJob !== null || eachInProgress}
            >
              <Icon icon={Settings} />
              설정
            </button>
          )}
        </div>
      )}
    </header>
  );

  const showArchiveStatus =
    screen === 'main' &&
    archive !== null &&
    !archiveLoading &&
    eachView === null &&
    droppedArchives === null &&
    createJob === null &&
    createCompletion === null &&
    job === null &&
    completion === null;
  const archiveListSize = archive
    ? directorySize(archive.entries, archive.currentDir)
    : 0;
  const selectionSize = archive ? selectedSize(archive.entries, archive.selectedPaths) : 0;
  const archiveListStatus =
    showArchiveStatus && archive !== null ? (
      <footer className="status-bar" aria-label="목록 상태">
        <span>
          <strong>{children.length}개 항목</strong>
          {archive.selectedPaths.length > 0 ? ` · ${archive.selectedPaths.length}개 선택됨` : ''}
        </span>
        <span className="mono">
          총 {formatSize(archiveListSize)}
          {archive.selectedPaths.length > 0 ? ` · 선택 ${formatSize(selectionSize)}` : ''}
        </span>
      </footer>
    ) : null;

  const errorAlert =
    error !== null ? (
      <div className="alert" role="alert">
        {error}
      </div>
    ) : null;
  const updateBanner =
    updateInfo !== null ? (
      <div className="update-banner" role="status">
        <div className="update-banner-text">
          <span>새 버전 {updateInfo.version}이 있습니다.</span>
          {updateInfo.notes ? (
            <span className="update-banner-notes" title={updateInfo.notes}>
              {updateInfo.notes}
            </span>
          ) : null}
        </div>
        <button
          type="button"
          className="secondary-button"
          onClick={() => void handleInstallUpdate()}
          disabled={installingUpdate}
        >
          {installingUpdate ? '설치 중…' : '새 버전 설치'}
        </button>
      </div>
    ) : null;

  const shortcutsDialog = shortcutsOpen ? <ShortcutsDialog onClose={closeShortcuts} /> : null;

  if (viewer !== null && archive !== null) {
    return (
      <div className="app">
        {titlebar}
        <Viewer
          gateway={gateway}
          archivePath={archive.path}
          password={archivePassword}
          images={viewer.images}
          startIndex={viewer.startIndex}
          doublePageDirection={settings.doublePageDirection}
          initialMode={settings.defaultViewMode}
          initialFitMode={settings.defaultFitMode}
          initialFullscreen={settings.openViewerFullscreen}
          keepZoomRotationOnPageTurn={settings.keepZoomRotationOnPageTurn}
          menuOpen={menuOpen}
          shortcutsOpen={shortcutsOpen}
          onClose={() => void leaveViewer()}
          onPositionChange={handleViewerPositionChange}
          topContent={
            errorAlert || updateBanner ? (
              <>
                {errorAlert}
                {updateBanner}
              </>
            ) : undefined
          }
        />
        {shortcutsDialog}
      </div>
    );
  }

  return (
    <div className="app">
      {titlebar}
      {updateBanner}
      {screen !== 'settings' && settings.fileAssociation && associationIssue !== null && (
        <button
          type="button"
          className="association-banner"
          onClick={() => void handleAssociationBannerClick()}
          disabled={openingAssociation}
        >
          이 .{associationIssue} 파일을 열 기본 앱이 Doleun_Zip으로 설정되어 있지 않습니다. 연결하시겠습니까?
        </button>
      )}
      <main className={showArchiveStatus ? 'main archive-main' : 'main'}>
        {errorAlert}
        {screen === 'settings' ? (
          settingsContent
        ) : (
          <>
            {notice !== null && (
              <div className="notice" role="alert">
                {notice}
              </div>
            )}
            {mainContent}
          </>
        )}
      </main>
      {archiveListStatus}
      {createProgressContent !== null && createConflictPrompt !== null && (
        <div className="dialog-backdrop">
          <section
            className="conflict-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-conflict-title"
          >
            <h1 id="create-conflict-title">같은 이름의 ZIP 파일이 있습니다</h1>
            <p>이미 같은 이름의 ZIP 파일이 있습니다. 어떻게 처리할지 선택해 주세요.</p>
            <p className="conflict-name">
              {archiveDisplayName(createConflictPrompt.conflicts[0] ?? '')}
            </p>
            <div className="dialog-actions">
              <button
                type="button"
                className="primary-button"
                onClick={() => void handleResolveCreateConflict('overwrite')}
                disabled={resolvingCreateConflict}
              >
                덮어쓰기
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() => void handleResolveCreateConflict('rename')}
                disabled={resolvingCreateConflict}
              >
                이름 바꿔 저장
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() => void handleCancelCreate()}
                disabled={resolvingCreateConflict || createCancelling}
              >
                취소
              </button>
            </div>
          </section>
        </div>
      )}
      {eachView !== null && !eachView.done && eachConflictPrompt !== null && (
        <div className="dialog-backdrop">
          <section
            className="conflict-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="each-conflict-title"
          >
            <h1 id="each-conflict-title">같은 이름의 파일이 있습니다</h1>
            <p>이미 같은 이름의 항목이 있습니다. 어떻게 처리할지 선택해 주세요.</p>
            <p className="conflict-name">{eachConflictPrompt.conflicts[0]}</p>
            {eachConflictPrompt.conflicts.length > 1 && (
              <p className="conflict-remaining">
                남은 충돌 {eachConflictPrompt.conflicts.length - 1}개
              </p>
            )}
            {eachCanApplyToAll && (
              <label className="conflict-apply-all">
                <input
                  type="checkbox"
                  checked={eachApplyToAll}
                  onChange={(event) => setEachApplyToAll(event.target.checked)}
                  disabled={resolvingEachConflict}
                />
                모두 적용
              </label>
            )}
            <div className="dialog-actions">
              <button
                type="button"
                className="primary-button"
                onClick={() => void handleResolveEachConflict('overwrite')}
                disabled={resolvingEachConflict}
              >
                덮어쓰기
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() => void handleResolveEachConflict('skip')}
                disabled={resolvingEachConflict}
              >
                건너뛰기
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() => void handleResolveEachConflict('rename')}
                disabled={resolvingEachConflict}
              >
                이름 바꿔 저장
              </button>
            </div>
          </section>
        </div>
      )}
      {zipDraft !== null && (
        <div className="dialog-backdrop">
          <section
            className="conflict-dialog zip-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="zip-dialog-title"
          >
            <h1 id="zip-dialog-title">ZIP으로 압축하기</h1>
            <p>압축 파일 이름과 선택적 비밀번호를 확인해 주세요.</p>
            <form className="password-form" onSubmit={handleZipSubmit}>
              <label className="password-label" htmlFor="zip-name">
                압축 파일 이름
              </label>
              <input
                id="zip-name"
                className="password-input"
                value={zipName}
                onChange={(event) => setZipName(event.target.value)}
                autoComplete="off"
                autoFocus
              />
              <p className="zip-location">저장 위치: {zipDraft.parentDir}</p>
              <label className="password-label" htmlFor="zip-password">
                비밀번호 (선택)
              </label>
              <input
                id="zip-password"
                className="password-input"
                type="password"
                value={zipPassword}
                onChange={(event) => setZipPassword(event.target.value)}
                autoComplete="new-password"
              />
              <label className="password-label" htmlFor="zip-password-confirm">
                비밀번호 확인
              </label>
              <input
                id="zip-password-confirm"
                className="password-input"
                type="password"
                value={zipPasswordConfirm}
                onChange={(event) => setZipPasswordConfirm(event.target.value)}
                autoComplete="new-password"
              />
              <label className="password-label" htmlFor="zip-split">
                분할 크기
              </label>
              <div className="zip-split-control">
                <select
                  id="zip-split"
                  className="password-input"
                  value={zipSplitChoice}
                  onChange={(event) => setZipSplitChoice(event.target.value as ZipSplitChoice)}
                >
                  {ZIP_SPLIT_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                {zipSplitChoice === 'custom' && (
                  <input
                    id="zip-split-custom"
                    className="password-input"
                    aria-label="직접 입력(MB)"
                    placeholder="MB (1~4096)"
                    inputMode="numeric"
                    value={zipSplitCustom}
                    onChange={(event) => setZipSplitCustom(event.target.value)}
                    autoComplete="off"
                  />
                )}
              </div>
              {zipError !== null && (
                <p className="password-error" role="alert">
                  {zipError}
                </p>
              )}
              <div className="dialog-actions">
                <button type="button" className="secondary-button" onClick={closeZipDialog}>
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
                  onClick={handlePasswordCancel}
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
      {shortcutsDialog}
    </div>
  );
}
