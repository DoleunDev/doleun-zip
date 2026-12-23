export type ErrorCode = 'unsupported_format' | 'corrupt_archive' | 'io_error' | 'unknown';

export interface ArchiveEntry {
  path: string;
  isDir: boolean;
  size: number;
}

export interface ArchiveListing {
  entries: ArchiveEntry[];
}

export interface ArchiveErrorPayload {
  code: ErrorCode;
  message: string;
}

export class ArchiveError extends Error {
  readonly code: ErrorCode;

  constructor(payload: ArchiveErrorPayload) {
    super(payload.message);
    this.name = 'ArchiveError';
    this.code = payload.code;
  }
}

export interface Gateway {
  pickArchive(): Promise<string | null>;
  listArchive(path: string): Promise<ArchiveListing>;
}
