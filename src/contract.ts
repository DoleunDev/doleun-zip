export const ERROR_CODES = [
  'unsupported_format',
  'corrupt_archive',
  'io_error',
  'name_conflict',
  'unsafe_path',
  'extraction_failed',
  'password_required',
  'wrong_password',
  'missing_part',
  'update_failed',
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

export type RemainingTimeState = 'calculating' | 'ready' | 'unavailable';

export interface ProgressMetrics {
  processedBytes: number;
  totalBytes: number;
  elapsedMs: number;
  speedBytesPerSecond: number;
  remainingSeconds: number | null;
  remainingState: RemainingTimeState;
}

export interface ExtractProgress extends ProgressMetrics {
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

export type ThemePreference = 'system' | 'light' | 'dark';

export type CompletionAction = 'show_completion' | 'open_folder' | 'close_silently';

export type DoublePageDirection = 'left_to_right' | 'right_to_left';

export type ViewerMode = 'single' | 'double' | 'vertical';

export type ViewerFitMode = 'width' | 'height';

export interface AppSettings {
  theme: ThemePreference;
  completionAction: CompletionAction;
  doublePageDirection: DoublePageDirection;
  defaultViewMode: ViewerMode;
  defaultFitMode: ViewerFitMode;
  openViewerFullscreen: boolean;
  keepZoomRotationOnPageTurn: boolean;
  fileAssociation: boolean;
  autoUpdate: boolean;
}

export interface UpdateInfo {
  version: string;
  notes: string | null;
}

export type WindowProfileKind = 'app' | 'viewer';

export interface WindowProfile {
  x: number;
  y: number;
  width: number;
  height: number;
  maximized: boolean;
}

export type LaunchAction =
  | 'open'
  | 'extract_here'
  | 'extract_each'
  | 'create_zip';

export interface LaunchRequest {
  action: LaunchAction;
  paths: string[];
}

export interface ReadingPosition {
  entryPath: string;
  page: number;
}

export interface PathInfo {
  path: string;
  name: string;
  isDir: boolean;
}

export interface CreateZipRequest {
  jobId: string;
  outputPath: string;
  sources: string[];
  password?: string | null;
  splitSizeBytes?: number | null;
}

export type CreateProgress = ExtractProgress;

export type CreateStatus = 'completed' | 'cancelled' | 'failed';

export interface CreateResult {
  outputPath: string;
  addedCount: number;
  status: CreateStatus;
  error?: ArchiveErrorPayload | null;
}

export interface Gateway {
  pickArchive(): Promise<string | null>;
  pickFolder(): Promise<string | null>;
  listArchive(path: string, password?: string): Promise<ArchiveListing>;
  readArchiveEntry(path: string, entryPath: string, password?: string): Promise<Uint8Array>;
  extractArchive(
    request: ExtractRequest,
    onProgress?: (progress: ExtractProgress) => void,
    onConflict?: (prompt: ConflictPrompt) => void,
  ): Promise<ExtractResult>;
  resolveConflict(jobId: string, resolution: ConflictResolution): Promise<void>;
  cancelExtract(jobId: string): Promise<void>;
  createZip(
    request: CreateZipRequest,
    onProgress?: (progress: CreateProgress) => void,
    onConflict?: (prompt: ConflictPrompt) => void,
  ): Promise<CreateResult>;
  cancelCreate(jobId: string): Promise<void>;
  inspectPaths(paths: string[]): Promise<PathInfo[]>;
  onFileDrop(listener: (paths: string[]) => void): Promise<() => void>;
  onLaunchRequest(listener: (requests: LaunchRequest[]) => void): Promise<() => void>;
  takeLaunchRequests(): Promise<LaunchRequest[]>;
  isProgressWindow(): Promise<boolean>;
  getProgressRequest(): Promise<LaunchRequest | null>;
  closeProgressWindow(): Promise<void>;
  onWindowCloseRequested(listener: () => void | Promise<void>): Promise<() => void>;
  getReadingPosition(archivePath: string): Promise<ReadingPosition | null>;
  saveReadingPosition(archivePath: string, position: ReadingPosition): Promise<void>;
  revealFolder(path: string): Promise<void>;
  getSettings(): Promise<AppSettings>;
  saveSettings(settings: AppSettings): Promise<AppSettings>;
  openDefaultAppsSettings(): Promise<void>;
  getFileAssociationIssue(): Promise<string | null>;
  openWithForExtension(extension: string): Promise<void>;
  closeWindow(): Promise<void>;
  minimizeWindow(): Promise<void>;
  toggleMaximizeWindow(): Promise<void>;
  startDraggingWindow(): Promise<void>;
  switchWindowProfile(profile: WindowProfileKind): Promise<void>;
  checkForUpdate(): Promise<UpdateInfo | null>;
  installUpdate(): Promise<void>;
}
