import { ArchiveError, type ArchiveEntry, type ArchiveErrorPayload, type ArchiveListing, type Gateway } from './contract';

export interface FakeArchiveSuccess extends ArchiveListing {}

export interface FakeArchiveFailure {
  error: ArchiveErrorPayload;
}

export type FakeArchive = FakeArchiveSuccess | FakeArchiveFailure;

export interface FakeConfig {
  pick?: string | null;
  archives?: Record<string, FakeArchive>;
}

export function createFakeGateway(config: FakeConfig = {}): Gateway {
  const archives = config.archives ?? {};
  return {
    async pickArchive() {
      return config.pick ?? null;
    },
    async listArchive(path: string) {
      const archive = archives[path];
      if (!archive) {
        throw new ArchiveError({ code: 'io_error', message: '파일을 읽을 수 없습니다.' });
      }
      if ('error' in archive) {
        throw new ArchiveError(archive.error);
      }
      return { entries: archive.entries.map((entry: ArchiveEntry) => ({ ...entry })) };
    },
  };
}

declare global {
  interface Window {
    __DOLEUN_FAKE__?: FakeConfig;
  }
}
