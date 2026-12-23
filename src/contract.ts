export const ERROR_CODES = [
  'unsupported_format',
  'corrupt_archive',
  'io_error',
  'name_conflict',
  'unsafe_path',
  'extraction_failed',
  'unknown',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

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

export interface ExtractRequest {
  jobId: string;
  archivePath: string;
  destination: string;
  entries: string[] | null;
}

export interface ExtractProgress {
  jobId: string;
  completed: number;
  total: number;
  currentEntry: string | null;
}

export type ExtractStatus = 'completed' | 'cancelled' | 'failed';

export interface ExtractResult {
  destination: string;
  extractedCount: number;
  status: ExtractStatus;
  error?: ArchiveErrorPayload | null;
}

export interface Gateway {
  pickArchive(): Promise<string | null>;
  pickFolder(): Promise<string | null>;
  listArchive(path: string): Promise<ArchiveListing>;
  extractArchive(request: ExtractRequest, onProgress?: (progress: ExtractProgress) => void): Promise<ExtractResult>;
  cancelExtract(jobId: string): Promise<void>;
  revealFolder(path: string): Promise<void>;
}
