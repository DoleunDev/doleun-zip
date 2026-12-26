export const PREFETCH_RADIUS = 3;
export const MAX_CACHED_IMAGES = 5;
export const MAX_CACHE_BYTES = 100 * 1024 * 1024;
const MAX_CONCURRENT_READS = PREFETCH_RADIUS * 2 + 1;

export type ViewerCacheReader = (
  archivePath: string,
  entryPath: string,
  password: string | null,
) => Promise<Uint8Array>;

export interface ViewerCacheOptions {
  read: ViewerCacheReader;
  maxEntries?: number;
  maxBytes?: number;
}

interface RequestDescriptor {
  archivePath: string;
  entryPath: string;
  password: string | null;
}

type EntryStatus = 'queued' | 'pending' | 'ready';

interface CacheEntry {
  key: string;
  descriptor: RequestDescriptor;
  status: EntryStatus;
  bytes: Uint8Array | null;
  promise: Promise<Uint8Array>;
  resolve: (bytes: Uint8Array) => void;
  reject: (error: unknown) => void;
  lastUsed: number;
  wanted: boolean;
  viewed: boolean;
}

export function viewerCacheKey(
  archivePath: string,
  entryPath: string,
  password: string | null,
): string {
  return `${archivePath}\u0000${entryPath}\u0000${password ?? ''}`;
}

export function prefetchIndices(centerIndex: number, total: number): number[] {
  if (total <= 0) return [];
  const center = Math.min(Math.max(0, centerIndex), total - 1);
  const start = Math.max(0, center - PREFETCH_RADIUS);
  const end = Math.min(total - 1, center + PREFETCH_RADIUS);
  const indices: number[] = [];
  for (let index = start; index <= end; index += 1) indices.push(index);
  return indices;
}

export class ViewerImageCache {
  private readonly entries = new Map<string, CacheEntry>();
  private desired = new Map<string, RequestDescriptor>();
  private readonly read: ViewerCacheReader;
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private sequence = 0;
  private activeReads = 0;
  private readyBytes = 0;

  constructor(options: ViewerCacheOptions) {
    this.read = options.read;
    this.maxEntries = options.maxEntries ?? MAX_CACHED_IMAGES;
    this.maxBytes = options.maxBytes ?? MAX_CACHE_BYTES;
  }

  peek(archivePath: string, entryPath: string, password: string | null): Uint8Array | null {
    const entry = this.entries.get(viewerCacheKey(archivePath, entryPath, password));
    return entry !== undefined && entry.status === 'ready' ? entry.bytes : null;
  }

  load(
    archivePath: string,
    entryPath: string,
    password: string | null,
    options: { viewed?: boolean } = {},
  ): Promise<Uint8Array> {
    const viewed = options.viewed ?? true;
    const descriptor: RequestDescriptor = { archivePath, entryPath, password };
    const key = viewerCacheKey(archivePath, entryPath, password);
    const entry = this.getOrCreateEntry(key, descriptor);
    entry.wanted = true;
    if (viewed) {
      entry.viewed = true;
      this.touch(entry);
      this.promoteDesired(key, descriptor);
    } else if (!this.desired.has(key)) {
      this.desired.set(key, descriptor);
    }
    this.pump();
    return entry.promise;
  }

  markViewed(archivePath: string, entryPath: string, password: string | null): void {
    const entry = this.entries.get(viewerCacheKey(archivePath, entryPath, password));
    if (entry === undefined) return;
    entry.viewed = true;
    this.touch(entry);
  }

  invalidate(archivePath: string, entryPath: string, password: string | null): void {
    const key = viewerCacheKey(archivePath, entryPath, password);
    const entry = this.entries.get(key);
    if (entry === undefined) return;
    if (entry.status === 'ready') {
      this.removeReady(entry);
      return;
    }
    this.entries.delete(key);
    if (entry.status === 'queued') {
      entry.reject(new Error('이미지 표시를 취소했습니다.'));
    }
  }

  setWindow(
    archivePath: string,
    password: string | null,
    imagePaths: string[],
    centerIndex: number,
  ): void {
    const indices = prefetchIndices(centerIndex, imagePaths.length);
    if (indices.length === 0) {
      this.desired = new Map();
      this.discardUnwanted();
      this.pump();
      return;
    }
    const center = Math.min(Math.max(0, centerIndex), imagePaths.length - 1);
    const priority = [...indices].sort(
      (a, b) => Math.abs(a - center) - Math.abs(b - center) || a - b,
    );
    const nextDesired = new Map<string, RequestDescriptor>();
    for (const index of priority) {
      const entryPath = imagePaths[index];
      const descriptor: RequestDescriptor = { archivePath, entryPath, password };
      nextDesired.set(viewerCacheKey(archivePath, entryPath, password), descriptor);
    }
    this.desired = nextDesired;

    const lruOrder = [...indices].sort(
      (a, b) => Math.abs(b - center) - Math.abs(a - center) || b - a,
    );
    for (const index of lruOrder) {
      const entryPath = imagePaths[index];
      const key = viewerCacheKey(archivePath, entryPath, password);
      const entry = this.getOrCreateEntry(key, { archivePath, entryPath, password });
      entry.wanted = true;
      this.touch(entry);
    }

    this.discardUnwanted();
    this.pump();
  }

  private getOrCreateEntry(key: string, descriptor: RequestDescriptor): CacheEntry {
    let entry = this.entries.get(key);
    if (entry === undefined) {
      entry = this.createEntry(key, descriptor);
      this.entries.set(key, entry);
    }
    return entry;
  }

  private createEntry(key: string, descriptor: RequestDescriptor): CacheEntry {
    let resolve!: (bytes: Uint8Array) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<Uint8Array>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    // 미리 읽기 실패는 현재 사진 표시를 막지 않아야 하므로 처리되지 않은 거부를 남기지 않는다.
    promise.catch(() => undefined);
    return {
      key,
      descriptor,
      status: 'queued',
      bytes: null,
      promise,
      resolve,
      reject,
      lastUsed: ++this.sequence,
      wanted: false,
      viewed: false,
    };
  }

  private touch(entry: CacheEntry): void {
    entry.lastUsed = ++this.sequence;
  }

  private promoteDesired(key: string, descriptor: RequestDescriptor): void {
    const next = new Map<string, RequestDescriptor>([[key, descriptor]]);
    for (const [otherKey, otherDescriptor] of this.desired) {
      if (otherKey !== key) next.set(otherKey, otherDescriptor);
    }
    this.desired = next;
  }

  private discardUnwanted(): void {
    for (const [key, entry] of Array.from(this.entries)) {
      if (this.desired.has(key)) continue;
      entry.wanted = false;
      if (entry.status === 'ready' && !entry.viewed) {
        this.removeReady(entry);
      } else if (entry.status === 'queued') {
        this.entries.delete(key);
        entry.reject(new Error('미리 읽기를 취소했습니다.'));
      }
    }
  }

  private removeReady(entry: CacheEntry): void {
    if (this.entries.get(entry.key) === entry) {
      this.entries.delete(entry.key);
    }
    if (entry.bytes !== null) {
      this.readyBytes -= entry.bytes.byteLength;
      entry.bytes = null;
    }
  }

  private enforceLimits(): void {
    for (;;) {
      const ready = Array.from(this.entries.values()).filter(
        (entry) => entry.status === 'ready',
      );
      if (ready.length <= this.maxEntries && this.readyBytes <= this.maxBytes) return;
      let oldest: CacheEntry | null = null;
      for (const entry of ready) {
        if (oldest === null || entry.lastUsed < oldest.lastUsed) oldest = entry;
      }
      if (oldest === null) return;
      this.removeReady(oldest);
    }
  }

  private pump(): void {
    while (this.activeReads < MAX_CONCURRENT_READS) {
      let next: CacheEntry | null = null;
      for (const key of this.desired.keys()) {
        const entry = this.entries.get(key);
        if (entry !== undefined && entry.status === 'queued') {
          next = entry;
          break;
        }
      }
      if (next === null) break;
      this.startRead(next);
    }
  }

  private startRead(entry: CacheEntry): void {
    entry.status = 'pending';
    this.activeReads += 1;
    let readPromise: Promise<Uint8Array>;
    try {
      readPromise = Promise.resolve(
        this.read(
          entry.descriptor.archivePath,
          entry.descriptor.entryPath,
          entry.descriptor.password,
        ),
      );
    } catch (error) {
      readPromise = Promise.reject(error);
    }
    readPromise.then(
      (bytes) => this.handleResolved(entry, bytes),
      (error: unknown) => this.handleRejected(entry, error),
    );
  }

  private handleResolved(entry: CacheEntry, bytes: Uint8Array): void {
    this.activeReads -= 1;
    if (this.entries.get(entry.key) === entry) {
      const wanted = entry.wanted || entry.viewed;
      if (!wanted || bytes.byteLength > this.maxBytes) {
        this.entries.delete(entry.key);
      } else {
        entry.status = 'ready';
        entry.bytes = bytes;
        this.readyBytes += bytes.byteLength;
        this.enforceLimits();
      }
    }
    entry.resolve(bytes);
    this.pump();
  }

  private handleRejected(entry: CacheEntry, error: unknown): void {
    this.activeReads -= 1;
    if (this.entries.get(entry.key) === entry) {
      this.entries.delete(entry.key);
    }
    entry.reject(error);
    this.pump();
  }
}
