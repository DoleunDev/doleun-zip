import {
  ArchiveError,
  type AppSettings,
  type ArchiveEntry,
  type ArchiveErrorPayload,
  type ConflictPrompt,
  type ConflictResolution,
  type CreateProgress,
  type CreateResult,
  type CreateZipRequest,
  type ExtractProgress,
  type ExtractRequest,
  type ExtractResult,
  type Gateway,
  type LaunchRequest,
  type PathInfo,
  type ReadingPosition,
  type UpdateInfo,
  type WindowProfile,
  type WindowProfileKind,
} from './contract';
import { advanceFakeProgress, FakeProgressTracker, pauseWhileWaiting } from './fakeProgress';
import { archiveDisplayName, directoryName, isArchiveName, joinPath } from './format';
import { DEFAULT_SETTINGS, normalizeSettings } from './settings';
import { ZIP_SPLIT_INVALID_MESSAGE } from './zipTarget';

export interface FakeArchiveFailure {
  error: ArchiveErrorPayload;
}

export interface FakeArchiveSuccess {
  entries: ArchiveEntry[];
  password?: string;
  passwordRequiredForList?: boolean;
  images?: Record<string, string>;
  archiveSize?: number;
  archiveModifiedMs?: number;
}

export type FakeArchive = FakeArchiveSuccess | FakeArchiveFailure;

const SETTINGS_KEY = 'doleun-zip.settings';
const POSITIONS_KEY = 'doleun-zip.reading-positions';
const WINDOW_PROFILES_KEY = 'doleun-zip.window-profiles';
const DEFAULT_WINDOW_PROFILE: WindowProfile = {
  x: 100,
  y: 80,
  width: 1000,
  height: 720,
  maximized: false,
};

const PASSWORD_REQUIRED_MESSAGE = '비밀번호가 필요한 압축 파일입니다. 비밀번호를 입력해 주세요.';
const WRONG_PASSWORD_MESSAGE = '비밀번호가 올바르지 않습니다. 다시 입력해 주세요.';

export interface FakeExtractConfig {
  startError?: ArchiveErrorPayload;
  failAfter?: number;
  failure?: ArchiveErrorPayload;
  delayMs?: number;
  conflicts?: string[];
}

export interface FakeCreateConfig {
  startError?: ArchiveErrorPayload;
  failAfter?: number;
  failure?: ArchiveErrorPayload;
  delayMs?: number;
  fileCount?: number;
  totalBytes?: number;
}

export interface FakeConflictDecision {
  jobId: string;
  file: string;
  resolution: ConflictResolution;
}

export interface FakeReadRequest {
  archivePath: string;
  entryPath: string;
  password: string | null;
}

export interface FakeUpdateConfig {
  available?: UpdateInfo | null;
  checkError?: string;
  installError?: string;
  installDelayMs?: number;
}

export interface FakeConfig {
  pick?: string | null;
  pickFolder?: string | null;
  archives?: Record<string, FakeArchive>;
  extract?: Record<string, FakeExtractConfig>;
  create?: FakeCreateConfig;
  settings?: Partial<AppSettings>;
  windowProfiles?: { app?: WindowProfile; viewer?: WindowProfile };
  folders?: string[];
  files?: string[];
  existingPaths?: string[];
  readDelays?: Record<string, number>;
  listDelayMs?: number;
  settingsDelayMs?: number;
  launch?: LaunchRequest[];
  unassociatedExtension?: string | null;
  update?: FakeUpdateConfig;
}

declare global {
  interface Window {
    __DOLEUN_FAKE__?: FakeConfig;
    __DOLEUN_FAKE_REVEALED__?: string[];
    __DOLEUN_FAKE_EXTRACT_REQUESTS__?: ExtractRequest[];
    __DOLEUN_FAKE_CONFLICT_DECISIONS__?: FakeConflictDecision[];
    __DOLEUN_FAKE_READ_REQUESTS__?: FakeReadRequest[];
    __DOLEUN_FAKE_CREATE_REQUESTS__?: CreateZipRequest[];
    __DOLEUN_FAKE_CREATE_RESULTS__?: CreateResult[];
    __DOLEUN_FAKE_CLOSED__?: boolean;
    __DOLEUN_FAKE_MINIMIZED__?: boolean;
    __DOLEUN_FAKE_MAXIMIZE_COUNT__?: number;
    __DOLEUN_FAKE_DRAG_COUNT__?: number;
    __DOLEUN_FAKE_LAUNCH__?: (request: LaunchRequest) => void;
    __DOLEUN_FAKE_CANCELLED__?: string[];
    __DOLEUN_FAKE_DEFAULT_APPS_OPENED__?: boolean;
    __DOLEUN_FAKE_OPEN_WITH__?: string;
    __DOLEUN_FAKE_UPDATE_CHECKS__?: number;
    __DOLEUN_FAKE_UPDATE_INSTALLS__?: number;
    __DOLEUN_FAKE_RESTARTED__?: boolean;
    __DOLEUN_FAKE_SETTINGS_RESOLVED__?: boolean;
    __DOLEUN_FAKE_WINDOW_PROFILE_SWITCHES__?: WindowProfileKind[];
    __DOLEUN_FAKE_WINDOW_PROFILES__?: {
      active: WindowProfileKind;
      app: WindowProfile | null;
      viewer: WindowProfile | null;
      window: WindowProfile;
    };
  }
}

function decodeDataUrl(value: string): Uint8Array {
  const comma = value.indexOf(',');
  const base64 = comma >= 0 ? value.slice(comma + 1) : value;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function normalizeWindowProfile(value: unknown): WindowProfile | null {
  if (typeof value !== 'object' || value === null) return null;
  const candidate = value as Partial<WindowProfile>;
  if (
    typeof candidate.x !== 'number' ||
    typeof candidate.y !== 'number' ||
    typeof candidate.width !== 'number' ||
    typeof candidate.height !== 'number' ||
    !Number.isFinite(candidate.x) ||
    !Number.isFinite(candidate.y) ||
    !Number.isFinite(candidate.width) ||
    !Number.isFinite(candidate.height) ||
    candidate.width <= 0 ||
    candidate.height <= 0
  ) {
    return null;
  }
  return {
    x: candidate.x,
    y: candidate.y,
    width: candidate.width,
    height: candidate.height,
    maximized: candidate.maximized === true,
  };
}

function cloneWindowProfile(profile: WindowProfile): WindowProfile {
  return { ...profile };
}

interface FakeWindowProfiles {
  app: WindowProfile | null;
  viewer: WindowProfile | null;
}

function loadFakeWindowProfiles(config: FakeConfig): FakeWindowProfiles {
  try {
    const saved = window.localStorage.getItem(WINDOW_PROFILES_KEY);
    if (saved !== null) {
      const parsed: unknown = JSON.parse(saved);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        const holder = parsed as { app?: unknown; viewer?: unknown };
        const app = normalizeWindowProfile(holder.app);
        const viewer = normalizeWindowProfile(holder.viewer);
        if (app !== null || viewer !== null) return { app, viewer };
      }
    }
  } catch {
    // 저장소를 읽지 못하면 설정값이나 기본 프로필로 시작한다.
  }
  const app =
    normalizeWindowProfile(config.windowProfiles?.app) ?? cloneWindowProfile(DEFAULT_WINDOW_PROFILE);
  const viewer = normalizeWindowProfile(config.windowProfiles?.viewer);
  return { app, viewer };
}

function loadStoredSettings(config: FakeConfig): AppSettings {
  try {
    const saved = window.localStorage.getItem(SETTINGS_KEY);
    if (saved !== null) {
      return normalizeSettings(JSON.parse(saved));
    }
  } catch {
    // 저장소를 읽지 못하면 설정 기본값으로 시작한다.
  }
  return normalizeSettings(config.settings ?? DEFAULT_SETTINGS);
}

interface StoredPosition {
  archiveSize: number;
  archiveModifiedMs: number;
  entryPath: string;
  page: number;
}

function loadStoredPositions(): Record<string, StoredPosition> {
  try {
    const saved = window.localStorage.getItem(POSITIONS_KEY);
    if (saved === null) return {};
    const parsed: unknown = JSON.parse(saved);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    return parsed as Record<string, StoredPosition>;
  } catch {
    return {};
  }
}

function writeStoredPositions(positions: Record<string, StoredPosition>): void {
  try {
    window.localStorage.setItem(POSITIONS_KEY, JSON.stringify(positions));
  } catch {
    // 저장소를 쓸 수 없어도 이번 실행에는 계속 쓴다.
  }
}

function fingerprint(archive: FakeArchive | undefined): { archiveSize: number; archiveModifiedMs: number } | null {
  if (!archive || 'error' in archive) return null;
  return {
    archiveSize: archive.archiveSize ?? 1000,
    archiveModifiedMs: archive.archiveModifiedMs ?? 1000,
  };
}

function uniqueFakePath(path: string, isTaken: (candidate: string) => boolean): string {
  if (!isTaken(path)) return path;
  const dir = directoryName(path);
  const name = archiveDisplayName(path);
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : '';
  for (let number = 1; ; number += 1) {
    const candidate = joinPath(dir, `${stem} (${number})${extension}`);
    if (!isTaken(candidate)) return candidate;
  }
}

function normalizeSelectionPath(raw: string): string {
  const replaced = raw.replace(/\\/g, '/');
  const trimmed = replaced.replace(/\/+$/, '');
  return trimmed.startsWith('./') ? trimmed.slice(2) : trimmed;
}

function matchesSelection(entries: string[] | null, path: string): boolean {
  if (entries === null) return true;
  return entries.some((wanted) => {
    const normalized = normalizeSelectionPath(wanted);
    return normalized.length > 0 && (path === normalized || path.startsWith(`${normalized}/`));
  });
}

function result(
  destination: string,
  extractedCount: number,
  status: ExtractResult['status'],
  error: ArchiveErrorPayload | null = null,
): ExtractResult {
  return { destination, extractedCount, status, error };
}

function createResult(
  outputPath: string,
  addedCount: number,
  status: CreateResult['status'],
  error: ArchiveErrorPayload | null = null,
): CreateResult {
  return { outputPath, addedCount, status, error };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createFakeGateway(config: FakeConfig = {}): Gateway {
  const archives = config.archives ?? {};
  const archiveIndex = new Map(
    Object.entries(archives).map(([path, archive]) => [path.toLowerCase(), archive]),
  );
  const getArchive = (path: string) => archiveIndex.get(path.toLowerCase());
  const getExtractConfig = (path: string): FakeExtractConfig => {
    if (!config.extract) return {};
    if (config.extract[path]) return config.extract[path];
    const match = Object.keys(config.extract).find(
      (key) => key.toLowerCase() === path.toLowerCase(),
    );
    return match ? config.extract[match] : {};
  };
  const cancelled = new Set<string>();
  const pendingConflicts = new Map<string, (resolution: ConflictResolution) => void>();
  const existingOutputs = new Set(
    (config.existingPaths ?? []).map((path) => path.toLowerCase()),
  );
  const launchListeners = new Set<(requests: LaunchRequest[]) => void>();
  let associationIssue = config.unassociatedExtension ?? null;
  const pendingLaunch = (config.launch ?? []).map((request) => ({
    ...request,
    paths: [...request.paths],
  }));
  const savedWindowProfiles = loadFakeWindowProfiles(config);
  let activeWindowProfile: WindowProfileKind = 'app';
  let currentWindowProfile = cloneWindowProfile(
    savedWindowProfiles.app ?? DEFAULT_WINDOW_PROFILE,
  );
  window.__DOLEUN_FAKE_WINDOW_PROFILE_SWITCHES__ = [];
  const persistWindowProfiles = () => {
    try {
      window.localStorage.setItem(WINDOW_PROFILES_KEY, JSON.stringify(savedWindowProfiles));
    } catch {
      // 저장소를 쓸 수 없어도 이번 실행에는 계속 쓴다.
    }
    window.__DOLEUN_FAKE_WINDOW_PROFILES__ = {
      active: activeWindowProfile,
      app: savedWindowProfiles.app ? cloneWindowProfile(savedWindowProfiles.app) : null,
      viewer: savedWindowProfiles.viewer ? cloneWindowProfile(savedWindowProfiles.viewer) : null,
      window: cloneWindowProfile(currentWindowProfile),
    };
  };
  const saveActiveWindowProfile = () => {
    if (activeWindowProfile === 'app') {
      savedWindowProfiles.app = cloneWindowProfile(currentWindowProfile);
    } else {
      savedWindowProfiles.viewer = cloneWindowProfile(currentWindowProfile);
    }
  };
  persistWindowProfiles();
  window.__DOLEUN_FAKE_LAUNCH__ = (request: LaunchRequest) => {
    const snapshot: LaunchRequest = { ...request, paths: [...request.paths] };
    for (const listener of Array.from(launchListeners)) {
      listener([snapshot]);
    }
  };

  function recordCreateResult(value: CreateResult) {
    window.__DOLEUN_FAKE_CREATE_RESULTS__ = window.__DOLEUN_FAKE_CREATE_RESULTS__ ?? [];
    window.__DOLEUN_FAKE_CREATE_RESULTS__.push(value);
    return value;
  }

  function recordCancel(jobId: string) {
    window.__DOLEUN_FAKE_CANCELLED__ = window.__DOLEUN_FAKE_CANCELLED__ ?? [];
    window.__DOLEUN_FAKE_CANCELLED__.push(jobId);
  }

  async function sleepUnlessCancelled(ms: number, jobId: string): Promise<boolean> {
    let elapsed = 0;
    const step = 10;
    while (elapsed < ms) {
      if (cancelled.has(jobId)) return true;
      const chunk = Math.min(step, ms - elapsed);
      await sleep(chunk);
      elapsed += chunk;
    }
    return cancelled.has(jobId);
  }

  return {
    async pickArchive() {
      return config.pick ?? null;
    },
    async pickFolder() {
      return config.pickFolder ?? null;
    },
    async listArchive(path: string, password?: string) {
      if (config.listDelayMs && config.listDelayMs > 0) await sleep(config.listDelayMs);
      const archive = getArchive(path);
      if (!archive) {
        throw new ArchiveError({ code: 'io_error', message: '파일을 읽을 수 없습니다.' });
      }
      if ('error' in archive) {
        throw new ArchiveError(archive.error);
      }
      const entries = archive.entries.map((entry: ArchiveEntry) => ({ ...entry }));
      if (archive.password) {
        if (archive.passwordRequiredForList !== false) {
          if (!password) {
            return { entries: [], passwordRequired: true };
          }
          if (password !== archive.password) {
            throw new ArchiveError({ code: 'wrong_password', message: WRONG_PASSWORD_MESSAGE });
          }
        } else if (password && password !== archive.password) {
          throw new ArchiveError({ code: 'wrong_password', message: WRONG_PASSWORD_MESSAGE });
        }
      }
      return { entries, passwordRequired: false };
    },
    async readArchiveEntry(path: string, entryPath: string, password?: string) {
      window.__DOLEUN_FAKE_READ_REQUESTS__ = window.__DOLEUN_FAKE_READ_REQUESTS__ ?? [];
      window.__DOLEUN_FAKE_READ_REQUESTS__.push({
        archivePath: path,
        entryPath,
        password: password ?? null,
      });
      const archive = getArchive(path);
      if (!archive) {
        throw new ArchiveError({ code: 'io_error', message: '파일을 읽을 수 없습니다.' });
      }
      if ('error' in archive) {
        throw new ArchiveError(archive.error);
      }
      if (archive.password) {
        if (!password) {
          throw new ArchiveError({ code: 'password_required', message: PASSWORD_REQUIRED_MESSAGE });
        }
        if (password !== archive.password) {
          throw new ArchiveError({ code: 'wrong_password', message: WRONG_PASSWORD_MESSAGE });
        }
      }
      const dataUrl = archive.images?.[entryPath];
      if (!dataUrl) {
        throw new ArchiveError({ code: 'corrupt_archive', message: '항목을 읽을 수 없습니다.' });
      }
      const delayMs = config.readDelays?.[entryPath];
      if (delayMs && delayMs > 0) await sleep(delayMs);
      return decodeDataUrl(dataUrl);
    },
    async extractArchive(
      request: ExtractRequest,
      onProgress?: (progress: ExtractProgress) => void,
      onConflict?: (prompt: ConflictPrompt) => void,
    ) {
      window.__DOLEUN_FAKE_EXTRACT_REQUESTS__ = window.__DOLEUN_FAKE_EXTRACT_REQUESTS__ ?? [];
      window.__DOLEUN_FAKE_EXTRACT_REQUESTS__.push({
        ...request,
        entries: request.entries === null ? null : [...request.entries],
      });

      const archive = getArchive(request.archivePath);
      if (!archive) {
        throw new ArchiveError({ code: 'io_error', message: '파일을 읽을 수 없습니다.' });
      }
      if ('error' in archive) {
        throw new ArchiveError(archive.error);
      }

      const behavior = getExtractConfig(request.archivePath);
      if (archive.password) {
        if (!request.password) {
          throw new ArchiveError({ code: 'password_required', message: PASSWORD_REQUIRED_MESSAGE });
        }
        if (request.password !== archive.password) {
          throw new ArchiveError({ code: 'wrong_password', message: WRONG_PASSWORD_MESSAGE });
        }
      }
      if (behavior.startError) {
        throw new ArchiveError(behavior.startError);
      }

      const targets = archive.entries.filter(
        (entry) => !entry.isDir && matchesSelection(request.entries, entry.path),
      );
      let total = targets.length;
      let totalBytes = targets.reduce(
        (sum, entry) => sum + (Number.isFinite(entry.size) ? Math.max(0, entry.size) : 0),
        0,
      );
      const conflictSet = new Set(behavior.conflicts ?? []);
      let stickyResolution: ConflictResolution | null = null;
      const tracker = new FakeProgressTracker(totalBytes, Date.now());
      let completed = 0;
      let lastEntry: string | null = null;
      let processedBytes = 0;
      const emitProgress = () => {
        onProgress?.({
          jobId: request.jobId,
          completed,
          total,
          currentEntry: lastEntry,
          ...tracker.snapshot(processedBytes, Date.now()),
        });
      };

      try {
        emitProgress();
        for (let index = 0; index < targets.length; index += 1) {
          const target = targets[index];
          if (conflictSet.has(target.path)) {
            let resolution: ConflictResolution | null = stickyResolution;
            if (resolution === null) {
              if (onConflict) {
                const remaining = targets
                  .slice(index)
                  .filter((entry) => conflictSet.has(entry.path))
                  .map((entry) => entry.path);
                const prompt: ConflictPrompt = { jobId: request.jobId, conflicts: remaining };
                resolution = await pauseWhileWaiting(
                  tracker,
                  () =>
                    new Promise<ConflictResolution>((resolve) => {
                      pendingConflicts.set(request.jobId, resolve);
                      onConflict(prompt);
                    }),
                );
                if (cancelled.has(request.jobId)) {
                  return result(request.destination, completed, 'cancelled');
                }
                window.__DOLEUN_FAKE_CONFLICT_DECISIONS__ =
                  window.__DOLEUN_FAKE_CONFLICT_DECISIONS__ ?? [];
                window.__DOLEUN_FAKE_CONFLICT_DECISIONS__.push({
                  jobId: request.jobId,
                  file: target.path,
                  resolution,
                });
              } else {
                resolution = { action: 'overwrite', applyAll: false };
              }
              if (resolution.applyAll) {
                stickyResolution = resolution;
              }
            }
            if (resolution.action === 'skip') {
              total -= 1;
              const skippedSize = Number.isFinite(target.size) ? Math.max(0, target.size) : 0;
              totalBytes = Math.max(0, totalBytes - skippedSize);
              tracker.setTotalBytes(totalBytes);
              emitProgress();
              continue;
            }
          }

          const delay = Math.max(0, behavior.delayMs ?? 10);
          const startProcessed = processedBytes;
          const endProcessed = Math.min(
            totalBytes,
            startProcessed + (Number.isFinite(target.size) ? Math.max(0, target.size) : 0),
          );
          const wasCancelled = await advanceFakeProgress(
            startProcessed,
            endProcessed,
            delay,
            (ms) => sleepUnlessCancelled(ms, request.jobId),
            (processed) => {
              processedBytes = processed;
              emitProgress();
            },
          );
          if (wasCancelled) {
            return result(request.destination, completed, 'cancelled');
          }
          if (behavior.failAfter !== undefined && completed === behavior.failAfter) {
            return result(
              request.destination,
              completed,
              'failed',
              behavior.failure ?? {
                code: 'extraction_failed',
                message: '압축을 푸는 중 오류가 발생했습니다.',
              },
            );
          }

          processedBytes = endProcessed;
          completed += 1;
          lastEntry = target.path;
          emitProgress();
        }
        processedBytes = totalBytes;
        emitProgress();
        return result(request.destination, completed, 'completed');
      } finally {
        pendingConflicts.delete(request.jobId);
        cancelled.delete(request.jobId);
      }
    },
    async resolveConflict(jobId: string, resolution: ConflictResolution) {
      const resolve = pendingConflicts.get(jobId);
      if (!resolve) {
        throw new ArchiveError({
          code: 'extraction_failed',
          message: '처리 중인 이름 충돌이 없습니다.',
        });
      }
      pendingConflicts.delete(jobId);
      resolve({ ...resolution });
    },
    async cancelExtract(jobId: string) {
      recordCancel(jobId);
      cancelled.add(jobId);
      const resolve = pendingConflicts.get(jobId);
      if (resolve) {
        pendingConflicts.delete(jobId);
        resolve({ action: 'skip', applyAll: false });
      }
    },
    async createZip(
      request: CreateZipRequest,
      onProgress?: (progress: CreateProgress) => void,
      onConflict?: (prompt: ConflictPrompt) => void,
    ) {
      window.__DOLEUN_FAKE_CREATE_REQUESTS__ = window.__DOLEUN_FAKE_CREATE_REQUESTS__ ?? [];
      window.__DOLEUN_FAKE_CREATE_REQUESTS__.push({
        ...request,
        sources: [...request.sources],
      });

      const behavior = config.create ?? {};
      if (behavior.startError) {
        throw new ArchiveError(behavior.startError);
      }
      if (request.splitSizeBytes !== undefined && request.splitSizeBytes !== null) {
        const split = request.splitSizeBytes;
        if (!Number.isInteger(split) || split < 1024 * 1024 || split > 4096 * 1024 * 1024) {
          throw new ArchiveError({
            code: 'extraction_failed',
            message: ZIP_SPLIT_INVALID_MESSAGE,
          });
        }
      }

      const total = behavior.fileCount ?? Math.max(1, request.sources.length);
      const totalBytes =
        behavior.totalBytes !== undefined
          ? Math.max(0, Math.floor(behavior.totalBytes))
          : total * 1024 * 1024;
      const tracker = new FakeProgressTracker(totalBytes, Date.now());
      let completed = 0;
      let processedBytes = 0;
      let lastEntry: string | null = null;
      const emitProgress = () => {
        onProgress?.({
          jobId: request.jobId,
          completed,
          total,
          currentEntry: lastEntry,
          ...tracker.snapshot(processedBytes, Date.now()),
        });
      };
      const isTaken = (candidate: string) => {
        const candidateLower = candidate.toLowerCase();
        if (existingOutputs.has(candidateLower)) return true;
        const candidateDir = directoryName(candidate).toLowerCase();
        const candidateName = archiveDisplayName(candidate).toLowerCase();
        const candidateBase =
          candidateName.length >= 4 && candidateName.endsWith('.zip')
            ? candidateName.slice(0, -4)
            : candidateName.replace(/\.[^.]+$/, '');
        for (const existing of existingOutputs) {
          if (directoryName(existing).toLowerCase() !== candidateDir) continue;
          const existingName = archiveDisplayName(existing).toLowerCase();
          if (existingName === `${candidateBase}.zip`) return true;
          if (existingName.startsWith(`${candidateBase}.z`)) {
            const rest = existingName.slice(candidateBase.length + 2);
            if (rest.length > 0 && /^\d+$/.test(rest)) return true;
          }
        }
        return false;
      };

      try {
        emitProgress();
        let outputPath = request.outputPath;
        if (isTaken(outputPath)) {
          let resolution: ConflictResolution;
          if (onConflict) {
            const prompt: ConflictPrompt = {
              jobId: request.jobId,
              conflicts: [outputPath],
            };
            resolution = await pauseWhileWaiting(
              tracker,
              () =>
                new Promise<ConflictResolution>((resolve) => {
                  pendingConflicts.set(request.jobId, resolve);
                  onConflict(prompt);
                }),
            );
            if (cancelled.has(request.jobId)) {
              return recordCreateResult(createResult(outputPath, 0, 'cancelled'));
            }
            window.__DOLEUN_FAKE_CONFLICT_DECISIONS__ =
              window.__DOLEUN_FAKE_CONFLICT_DECISIONS__ ?? [];
            window.__DOLEUN_FAKE_CONFLICT_DECISIONS__.push({
              jobId: request.jobId,
              file: outputPath,
              resolution,
            });
          } else {
            resolution = { action: 'overwrite', applyAll: false };
          }
          if (resolution.action === 'skip') {
            return recordCreateResult(createResult(outputPath, 0, 'cancelled'));
          }
          if (resolution.action === 'rename') {
            outputPath = uniqueFakePath(outputPath, isTaken);
          }
        }

        for (let index = 0; index < total; index += 1) {
          const startProcessed = processedBytes;
          const endProcessed = Math.floor(((index + 1) * totalBytes) / total);
          const delay = Math.max(0, behavior.delayMs ?? 10);
          const wasCancelled = await advanceFakeProgress(
            startProcessed,
            endProcessed,
            delay,
            (ms) => sleepUnlessCancelled(ms, request.jobId),
            (processed) => {
              processedBytes = processed;
              emitProgress();
            },
          );
          if (wasCancelled) {
            return recordCreateResult(createResult(outputPath, 0, 'cancelled'));
          }
          if (behavior.failAfter !== undefined && completed === behavior.failAfter) {
            return recordCreateResult(
              createResult(
                outputPath,
                0,
                'failed',
                behavior.failure ?? {
                  code: 'extraction_failed',
                  message: '압축하는 중 오류가 발생했습니다.',
                },
              ),
            );
          }
          processedBytes = endProcessed;
          completed += 1;
          const sourceName = archiveDisplayName(request.sources[0] ?? '');
          lastEntry = total > 0 ? `${sourceName}/${index + 1}` : sourceName;
          emitProgress();
        }
        processedBytes = totalBytes;
        emitProgress();
        existingOutputs.add(outputPath.toLowerCase());
        return recordCreateResult(createResult(outputPath, completed, 'completed'));
      } finally {
        pendingConflicts.delete(request.jobId);
        cancelled.delete(request.jobId);
      }
    },
    async cancelCreate(jobId: string) {
      recordCancel(jobId);
      cancelled.add(jobId);
      const resolve = pendingConflicts.get(jobId);
      if (resolve) {
        pendingConflicts.delete(jobId);
        resolve({ action: 'skip', applyAll: false });
      }
    },
    async inspectPaths(paths: string[]) {
      const folders = new Set((config.folders ?? []).map((path) => path.toLowerCase()));
      const files = new Set((config.files ?? []).map((path) => path.toLowerCase()));
      return paths.map((path): PathInfo => {
        const name = archiveDisplayName(path);
        const key = path.toLowerCase();
        let isDir: boolean;
        if (folders.has(key)) {
          isDir = true;
        } else if (getArchive(path) !== undefined || files.has(key) || isArchiveName(name)) {
          isDir = false;
        } else {
          isDir = true;
        }
        return { path, name, isDir };
      });
    },
    async onFileDrop(listener: (paths: string[]) => void) {
      const handleDrop = (event: Event) => {
        const transfer = (event as DragEvent).dataTransfer;
        if (!transfer) return;
        const custom = transfer.getData('application/x-doleun-paths');
        const plain = custom || transfer.getData('text/plain');
        if (!plain) return;
        event.preventDefault();
        let paths: string[];
        try {
          const parsed: unknown = JSON.parse(plain);
          paths = Array.isArray(parsed)
            ? parsed.map((value) => String(value))
            : plain.split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
        } catch {
          paths = plain.split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
        }
        if (paths.length > 0) listener(paths);
      };
      const preventDefault = (event: Event) => event.preventDefault();
      window.addEventListener('drop', handleDrop);
      window.addEventListener('dragover', preventDefault);
      return () => {
        window.removeEventListener('drop', handleDrop);
        window.removeEventListener('dragover', preventDefault);
      };
    },
    async onLaunchRequest(listener: (requests: LaunchRequest[]) => void) {
      launchListeners.add(listener);
      return () => {
        launchListeners.delete(listener);
      };
    },
    async takeLaunchRequests() {
      return pendingLaunch.splice(0, pendingLaunch.length);
    },
    async isProgressWindow() {
      return new URLSearchParams(window.location.search).has('progress');
    },
    async getProgressRequest() {
      const params = new URLSearchParams(window.location.search);
      const action = params.get('progress');
      if (action !== 'extract_here' && action !== 'extract_each' && action !== 'create_zip') {
        return null;
      }
      const paths = params.getAll('path').filter((path) => path.length > 0);
      if (paths.length === 0) return null;
      return { action, paths };
    },
    async closeProgressWindow() {
      window.__DOLEUN_FAKE_CLOSED__ = true;
    },
    async onWindowCloseRequested() {
      return () => undefined;
    },
    async getReadingPosition(archivePath: string) {
      const record = loadStoredPositions()[archivePath.toLowerCase()];
      if (!record) return null;
      const current = fingerprint(getArchive(archivePath));
      if (!current) return null;
      if (
        record.archiveSize !== current.archiveSize ||
        record.archiveModifiedMs !== current.archiveModifiedMs ||
        !record.entryPath ||
        !(record.page > 0)
      ) {
        return null;
      }
      return { entryPath: record.entryPath, page: record.page } satisfies ReadingPosition;
    },
    async saveReadingPosition(archivePath: string, position: ReadingPosition) {
      const current = fingerprint(getArchive(archivePath));
      if (!current || !position.entryPath || !(position.page > 0)) {
        throw new ArchiveError({ code: 'io_error', message: '읽던 위치를 저장하지 못했습니다.' });
      }
      const positions = loadStoredPositions();
      positions[archivePath.toLowerCase()] = {
        archiveSize: current.archiveSize,
        archiveModifiedMs: current.archiveModifiedMs,
        entryPath: position.entryPath,
        page: position.page,
      };
      writeStoredPositions(positions);
    },
    async revealFolder(path: string) {
      window.__DOLEUN_FAKE_REVEALED__ = window.__DOLEUN_FAKE_REVEALED__ ?? [];
      window.__DOLEUN_FAKE_REVEALED__.push(path);
    },
    async getSettings() {
      if (config.settingsDelayMs && config.settingsDelayMs > 0) {
        await sleep(config.settingsDelayMs);
      }
      const settings = loadStoredSettings(config);
      window.__DOLEUN_FAKE_SETTINGS_RESOLVED__ = true;
      return settings;
    },
    async saveSettings(settings: AppSettings) {
      const normalized = normalizeSettings(settings);
      try {
        window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(normalized));
      } catch {
        // 저장소를 쓸 수 없어도 이번 실행에는 적용한다.
      }
      return normalized;
    },
    async openDefaultAppsSettings() {
      window.__DOLEUN_FAKE_DEFAULT_APPS_OPENED__ = true;
    },
    async getFileAssociationIssue() {
      return associationIssue;
    },
    async openWithForExtension(extension: string) {
      window.__DOLEUN_FAKE_OPEN_WITH__ = extension;
      associationIssue = null;
      window.dispatchEvent(new Event('focus'));
    },
    async closeWindow() {
      window.__DOLEUN_FAKE_CLOSED__ = true;
    },
    async minimizeWindow() {
      window.__DOLEUN_FAKE_MINIMIZED__ = true;
    },
    async toggleMaximizeWindow() {
      window.__DOLEUN_FAKE_MAXIMIZE_COUNT__ = (window.__DOLEUN_FAKE_MAXIMIZE_COUNT__ ?? 0) + 1;
      currentWindowProfile = {
        ...currentWindowProfile,
        maximized: !currentWindowProfile.maximized,
      };
      saveActiveWindowProfile();
      persistWindowProfiles();
    },
    async startDraggingWindow() {
      window.__DOLEUN_FAKE_DRAG_COUNT__ = (window.__DOLEUN_FAKE_DRAG_COUNT__ ?? 0) + 1;
    },
    async switchWindowProfile(profile: WindowProfileKind) {
      saveActiveWindowProfile();
      if (profile === 'viewer' && savedWindowProfiles.viewer === null) {
        savedWindowProfiles.viewer = savedWindowProfiles.app
          ? cloneWindowProfile(savedWindowProfiles.app)
          : cloneWindowProfile(currentWindowProfile);
      }
      activeWindowProfile = profile;
      const target = profile === 'app' ? savedWindowProfiles.app : savedWindowProfiles.viewer;
      currentWindowProfile = cloneWindowProfile(target ?? DEFAULT_WINDOW_PROFILE);
      window.__DOLEUN_FAKE_WINDOW_PROFILE_SWITCHES__ =
        window.__DOLEUN_FAKE_WINDOW_PROFILE_SWITCHES__ ?? [];
      window.__DOLEUN_FAKE_WINDOW_PROFILE_SWITCHES__.push(profile);
      persistWindowProfiles();
    },
    async checkForUpdate() {
      window.__DOLEUN_FAKE_UPDATE_CHECKS__ = (window.__DOLEUN_FAKE_UPDATE_CHECKS__ ?? 0) + 1;
      const behavior = config.update ?? {};
      if (behavior.checkError) {
        throw new ArchiveError({ code: 'update_failed', message: behavior.checkError });
      }
      return behavior.available ?? null;
    },
    async installUpdate() {
      window.__DOLEUN_FAKE_UPDATE_INSTALLS__ =
        (window.__DOLEUN_FAKE_UPDATE_INSTALLS__ ?? 0) + 1;
      const behavior = config.update ?? {};
      if (behavior.installDelayMs && behavior.installDelayMs > 0) {
        await sleep(behavior.installDelayMs);
      }
      if (behavior.installError) {
        throw new ArchiveError({ code: 'update_failed', message: behavior.installError });
      }
      window.__DOLEUN_FAKE_RESTARTED__ = true;
    },
  };
}
