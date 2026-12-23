import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import {
  ArchiveError,
  type ArchiveErrorPayload,
  type ArchiveListing,
  type ErrorCode,
  type ExtractProgress,
  type ExtractRequest,
  type ExtractResult,
  type Gateway,
} from './contract';

const ERROR_CODES: readonly ErrorCode[] = [
  'unsupported_format',
  'corrupt_archive',
  'io_error',
  'name_conflict',
  'unsafe_path',
  'extraction_failed',
  'unknown',
];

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
      try {
        return await invoke<ArchiveListing>('list_archive', { path });
      } catch (error) {
        throw normalizeError(error);
      }
    },
    async extractArchive(request: ExtractRequest, onProgress?: (progress: ExtractProgress) => void) {
      let unlisten: UnlistenFn | undefined;
      if (onProgress) {
        unlisten = await listen<ExtractProgress>('extract-progress', (event) => {
          if (event.payload.jobId === request.jobId) onProgress(event.payload);
        });
      }
      try {
        return await invoke<ExtractResult>('extract_archive', { request });
      } catch (error) {
        throw normalizeError(error);
      } finally {
        unlisten?.();
      }
    },
    async cancelExtract(jobId: string) {
      try {
        await invoke('cancel_extract', { jobId });
      } catch (error) {
        throw normalizeError(error);
      }
    },
    async revealFolder(path: string) {
      try {
        await invoke('reveal_folder', { path });
      } catch (error) {
        throw normalizeError(error);
      }
    },
  };
}
