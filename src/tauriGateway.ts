import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import {
  ArchiveError,
  ERROR_CODES,
  type ArchiveErrorPayload,
  type ArchiveListing,
  type ErrorCode,
  type ExtractProgress,
  type ExtractRequest,
  type ExtractResult,
  type Gateway,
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
        filters: [{ name: 'ZIP 압축 파일', extensions: ['zip'] }],
      });
      return typeof selected === 'string' ? selected : null;
    },
    async pickFolder() {
      const selected = await open({ multiple: false, directory: true });
      return typeof selected === 'string' ? selected : null;
    },
    async listArchive(path: string) {
      return invokeOrThrow<ArchiveListing>('list_archive', { path });
    },
    async extractArchive(request: ExtractRequest, onProgress?: (progress: ExtractProgress) => void) {
      let unlisten: UnlistenFn | undefined;
      if (onProgress) {
        unlisten = await listen<ExtractProgress>('extract-progress', (event) => {
          if (event.payload.jobId === request.jobId) onProgress(event.payload);
        });
      }
      try {
        return await invokeOrThrow<ExtractResult>('extract_archive', { request });
      } finally {
        unlisten?.();
      }
    },
    async cancelExtract(jobId: string) {
      await invokeOrThrow<void>('cancel_extract', { jobId });
    },
    async revealFolder(path: string) {
      await invokeOrThrow<void>('reveal_folder', { path });
    },
  };
}
