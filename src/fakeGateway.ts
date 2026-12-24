import {
  ArchiveError,
  type AppSettings,
  type ArchiveEntry,
  type ArchiveErrorPayload,
  type ConflictPrompt,
  type ConflictResolution,
  type ExtractProgress,
  type ExtractRequest,
  type ExtractResult,
  type Gateway,
} from './contract';
import { DEFAULT_SETTINGS, normalizeSettings } from './settings';

export interface FakeArchiveFailure {
  error: ArchiveErrorPayload;
}

export interface FakeArchiveSuccess {
  entries: ArchiveEntry[];
  password?: string;
  passwordRequiredForList?: boolean;
  images?: Record<string, string>;
}

export type FakeArchive = FakeArchiveSuccess | FakeArchiveFailure;

const SETTINGS_KEY = 'doleun-zip.settings';

const PASSWORD_REQUIRED_MESSAGE = '비밀번호가 필요한 압축 파일입니다. 비밀번호를 입력해 주세요.';
const WRONG_PASSWORD_MESSAGE = '비밀번호가 올바르지 않습니다. 다시 입력해 주세요.';

export interface FakeExtractConfig {
  startError?: ArchiveErrorPayload;
  failAfter?: number;
  failure?: ArchiveErrorPayload;
  delayMs?: number;
  conflicts?: string[];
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

export interface FakeConfig {
  pick?: string | null;
  pickFolder?: string | null;
  archives?: Record<string, FakeArchive>;
  extract?: Record<string, FakeExtractConfig>;
  settings?: Partial<AppSettings>;
}

declare global {
  interface Window {
    __DOLEUN_FAKE__?: FakeConfig;
    __DOLEUN_FAKE_REVEALED__?: string[];
    __DOLEUN_FAKE_EXTRACT_REQUESTS__?: ExtractRequest[];
    __DOLEUN_FAKE_CONFLICT_DECISIONS__?: FakeConflictDecision[];
    __DOLEUN_FAKE_READ_REQUESTS__?: FakeReadRequest[];
    __DOLEUN_FAKE_CLOSED__?: boolean;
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createFakeGateway(config: FakeConfig = {}): Gateway {
  const archives = config.archives ?? {};
  const cancelled = new Set<string>();
  const pendingConflicts = new Map<string, (resolution: ConflictResolution) => void>();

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
      const archive = archives[path];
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
      const archive = archives[path];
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

      const archive = archives[request.archivePath];
      if (!archive) {
        throw new ArchiveError({ code: 'io_error', message: '파일을 읽을 수 없습니다.' });
      }
      if ('error' in archive) {
        throw new ArchiveError(archive.error);
      }

      const behavior = config.extract?.[request.archivePath] ?? {};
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
      const total = targets.length;
      const conflictSet = new Set(behavior.conflicts ?? []);
      let stickyResolution: ConflictResolution | null = null;
      const emit = (completed: number, currentEntry: string | null) => {
        onProgress?.({ jobId: request.jobId, completed, total, currentEntry });
      };

      try {
        emit(0, null);
        let completed = 0;
        for (let index = 0; index < targets.length; index += 1) {
          const target = targets[index];
          const delay = behavior.delayMs ?? 10;
          const wasCancelled = await sleepUnlessCancelled(delay, request.jobId);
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

          if (conflictSet.has(target.path)) {
            let resolution: ConflictResolution | null = stickyResolution;
            if (resolution === null) {
              if (onConflict) {
                const remaining = targets
                  .slice(index)
                  .filter((entry) => conflictSet.has(entry.path))
                  .map((entry) => entry.path);
                const prompt: ConflictPrompt = { jobId: request.jobId, conflicts: remaining };
                resolution = await new Promise<ConflictResolution>((resolve) => {
                  pendingConflicts.set(request.jobId, resolve);
                  onConflict(prompt);
                });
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
              continue;
            }
          }

          completed += 1;
          emit(completed, target.path);
        }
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
      cancelled.add(jobId);
      const resolve = pendingConflicts.get(jobId);
      if (resolve) {
        pendingConflicts.delete(jobId);
        resolve({ action: 'skip', applyAll: false });
      }
    },
    async revealFolder(path: string) {
      window.__DOLEUN_FAKE_REVEALED__ = window.__DOLEUN_FAKE_REVEALED__ ?? [];
      window.__DOLEUN_FAKE_REVEALED__.push(path);
    },
    async getSettings() {
      return loadStoredSettings(config);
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
    async closeWindow() {
      window.__DOLEUN_FAKE_CLOSED__ = true;
    },
  };
}
