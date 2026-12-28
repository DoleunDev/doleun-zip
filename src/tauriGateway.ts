import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { open } from '@tauri-apps/plugin-dialog';
import {
  ArchiveError,
  ERROR_CODES,
  type AppSettings,
  type ArchiveErrorPayload,
  type ArchiveListing,
  type ConflictPrompt,
  type ConflictResolution,
  type CreateProgress,
  type CreateResult,
  type CreateZipRequest,
  type ErrorCode,
  type ExtractProgress,
  type ExtractRequest,
  type ExtractResult,
  type Gateway,
  type LaunchRequest,
  type PathInfo,
  type ReadingPosition,
  type UpdateInfo,
  type WindowProfileKind,
} from './contract';

function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && (ERROR_CODES as readonly string[]).includes(value);
}

function isArchiveErrorPayload(value: unknown): value is ArchiveErrorPayload {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { code?: unknown; message?: unknown };
  return isErrorCode(candidate.code) && typeof candidate.message === 'string';
}

function normalizeError(error: unknown): ArchiveError {
  if (isArchiveErrorPayload(error)) {
    return new ArchiveError({ code: error.code, message: error.message });
  }
  return new ArchiveError({ code: 'unknown', message: '파일을 열지 못했습니다.' });
}

async function invokeOrThrow<T>(command: string, args: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    throw normalizeError(error);
  }
}

export function createTauriGateway(): Gateway {
  return {
    async pickArchive() {
      const selected = await open({
        multiple: false,
        directory: false,
        filters: [
          {
            name: '지원하는 압축 파일',
            extensions: ['zip', '7z', 'rar', 'tar', 'gz', 'z01', '001'],
          },
        ],
      });
      return typeof selected === 'string' ? selected : null;
    },
    async pickFolder() {
      const selected = await open({ multiple: false, directory: true });
      return typeof selected === 'string' ? selected : null;
    },
    async listArchive(path: string, password?: string) {
      return invokeOrThrow<ArchiveListing>('list_archive', { path, password: password ?? null });
    },
    async readArchiveEntry(path: string, entryPath: string, password?: string) {
      const result = await invokeOrThrow<ArrayBuffer | number[]>('read_archive_entry', {
        path,
        entryPath,
        password: password ?? null,
      });
      return result instanceof ArrayBuffer ? new Uint8Array(result) : Uint8Array.from(result);
    },
    async extractArchive(
      request: ExtractRequest,
      onProgress?: (progress: ExtractProgress) => void,
      onConflict?: (prompt: ConflictPrompt) => void,
    ) {
      const unlisteners: UnlistenFn[] = [];
      if (onProgress) {
        unlisteners.push(
          await listen<ExtractProgress>('extract-progress', (event) => {
            if (event.payload.jobId === request.jobId) onProgress(event.payload);
          }),
        );
      }
      if (onConflict) {
        unlisteners.push(
          await listen<ConflictPrompt>('extract-conflict', (event) => {
            if (event.payload.jobId === request.jobId) onConflict(event.payload);
          }),
        );
      }
      try {
        return await invokeOrThrow<ExtractResult>('extract_archive', { request });
      } finally {
        for (const unlisten of unlisteners) unlisten();
      }
    },
    async resolveConflict(jobId: string, resolution: ConflictResolution) {
      await invokeOrThrow<void>('resolve_conflict', { jobId, resolution });
    },
    async cancelExtract(jobId: string) {
      await invokeOrThrow<void>('cancel_extract', { jobId });
    },
    async createZip(
      request: CreateZipRequest,
      onProgress?: (progress: CreateProgress) => void,
      onConflict?: (prompt: ConflictPrompt) => void,
    ) {
      const unlisteners: UnlistenFn[] = [];
      if (onProgress) {
        unlisteners.push(
          await listen<CreateProgress>('create-progress', (event) => {
            if (event.payload.jobId === request.jobId) onProgress(event.payload);
          }),
        );
      }
      if (onConflict) {
        unlisteners.push(
          await listen<ConflictPrompt>('create-conflict', (event) => {
            if (event.payload.jobId === request.jobId) onConflict(event.payload);
          }),
        );
      }
      try {
        return await invokeOrThrow<CreateResult>('create_zip', { request });
      } finally {
        for (const unlisten of unlisteners) unlisten();
      }
    },
    async cancelCreate(jobId: string) {
      await invokeOrThrow<void>('cancel_create', { jobId });
    },
    async inspectPaths(paths: string[]) {
      return invokeOrThrow<PathInfo[]>('inspect_paths', { paths });
    },
    async onFileDrop(listener: (paths: string[]) => void) {
      return getCurrentWebviewWindow().onDragDropEvent((event) => {
        if (event.payload.type === 'drop') listener(event.payload.paths);
      });
    },
    async onLaunchRequest(listener: (requests: LaunchRequest[]) => void) {
      let disposed = false;
      let running = false;
      let rerun = false;
      const deliver = async () => {
        if (disposed) return;
        if (running) {
          rerun = true;
          return;
        }
        running = true;
        try {
          do {
            rerun = false;
            const requests = await invokeOrThrow<LaunchRequest[]>('take_launch_requests', {});
            if (!disposed && requests.length > 0) listener(requests);
          } while (rerun && !disposed);
        } catch {
          // 실행 인자를 읽지 못해도 앱은 계속 연다.
        } finally {
          running = false;
        }
      };
      const unlisten = await listen('launch-request', () => {
        void deliver();
      });
      return () => {
        disposed = true;
        unlisten();
      };
    },
    async takeLaunchRequests() {
      return invokeOrThrow<LaunchRequest[]>('take_launch_requests', {});
    },
    async isProgressWindow() {
      return invokeOrThrow<boolean>('is_progress_window', {});
    },
    async getProgressRequest() {
      return invokeOrThrow<LaunchRequest | null>('get_progress_request', {});
    },
    async closeProgressWindow() {
      await invokeOrThrow<void>('close_progress_window', {});
    },
    async onWindowCloseRequested(listener) {
      const unlisten = await getCurrentWindow().onCloseRequested(async (event) => {
        event.preventDefault();
        await listener();
      });
      return unlisten;
    },
    async getReadingPosition(archivePath: string) {
      return invokeOrThrow<ReadingPosition | null>('get_reading_position', {
        path: archivePath,
      });
    },
    async saveReadingPosition(archivePath: string, position: ReadingPosition) {
      await invokeOrThrow<void>('save_reading_position', { path: archivePath, position });
    },
    async revealFolder(path: string) {
      await invokeOrThrow<void>('reveal_folder', { path });
    },
    async getSettings() {
      return invokeOrThrow<AppSettings>('get_settings', {});
    },
    async saveSettings(settings: AppSettings) {
      return invokeOrThrow<AppSettings>('save_settings', { settings });
    },
    async openDefaultAppsSettings() {
      await invokeOrThrow<void>('open_default_apps_settings', {});
    },
    async getFileAssociationIssue() {
      return invokeOrThrow<string | null>('get_file_association_issue', {});
    },
    async openWithForExtension(extension: string) {
      await invokeOrThrow<void>('open_with_for_extension', { extension });
    },
    async closeWindow() {
      await getCurrentWindow().close();
    },
    async minimizeWindow() {
      await getCurrentWindow().minimize();
    },
    async toggleMaximizeWindow() {
      await getCurrentWindow().toggleMaximize();
    },
    async startDraggingWindow() {
      await getCurrentWindow().startDragging();
    },
    async switchWindowProfile(profile: WindowProfileKind) {
      await invokeOrThrow<void>('switch_window_profile', { profile });
    },
    async checkForUpdate() {
      return invokeOrThrow<UpdateInfo | null>('check_for_update', {});
    },
    async installUpdate() {
      await invokeOrThrow<void>('install_update', {});
    },
  };
}
