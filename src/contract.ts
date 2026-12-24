export const ERROR_CODES = [
  'unsupported_format',
  'corrupt_archive',
  'io_error',
  'name_conflict',
  'unsafe_path',
  'extraction_failed',
  'password_required',
  'wrong_password',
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
  passwordRequired: boolean;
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
  password?: string | null;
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

export type ConflictAction = 'overwrite' | 'skip' | 'rename';

export type ConflictPolicy = 'ask' | ConflictAction;

export interface ConflictResolution {
  action: ConflictAction;
  applyAll: boolean;
}

export interface ConflictPrompt {
  jobId: string;
  conflicts: string[];
}

export interface Gateway {
  pickArchive(): Promise<string | null>;
  pickFolder(): Promise<string | null>;
  listArchive(path: string, password?: string): Promise<ArchiveListing>;
  extractArchive(
    request: ExtractRequest,
    onProgress?: (progress: ExtractProgress) => void,
    onConflict?: (prompt: ConflictPrompt) => void,
  ): Promise<ExtractResult>;
  resolveConflict(jobId: string, resolution: ConflictResolution): Promise<void>;
  cancelExtract(jobId: string): Promise<void>;
  revealFolder(path: string): Promise<void>;
}
