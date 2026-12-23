import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { ArchiveError, type ArchiveErrorPayload, type ArchiveListing, type ErrorCode, type Gateway } from './contract';

const ERROR_CODES: readonly ErrorCode[] = ['unsupported_format', 'corrupt_archive', 'io_error', 'unknown'];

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
    async listArchive(path: string) {
      try {
        return await invoke<ArchiveListing>('list_archive', { path });
      } catch (error) {
        throw normalizeError(error);
      }
    },
  };
}
