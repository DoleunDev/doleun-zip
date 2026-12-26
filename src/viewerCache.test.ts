import { describe, expect, it, vi } from 'vitest';
import {
  MAX_CACHED_IMAGES,
  MAX_CACHE_BYTES,
  ViewerImageCache,
  prefetchIndices,
  type ViewerCacheReader,
} from './viewerCache';

function imagePaths(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `pages/${index + 1}.png`);
}

function bytesOfSize(size: number): Uint8Array {
  return new Uint8Array(size).fill(7);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

describe('viewer prefetch cache', () => {
  it('requests the current image and three images on each side in overall order', async () => {
    const paths = imagePaths(10);
    const read = vi.fn<ViewerCacheReader>(async () => bytesOfSize(1));
    const cache = new ViewerImageCache({ read });

    cache.setWindow('comic.zip', 'secret', paths, 4);
    await flush();

    expect(prefetchIndices(4, 10)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    const requested = read.mock.calls.map((call) => call[1]).sort();
    expect(requested).toEqual([
      'pages/2.png',
      'pages/3.png',
      'pages/4.png',
      'pages/5.png',
      'pages/6.png',
      'pages/7.png',
      'pages/8.png',
    ]);
    expect(read.mock.calls.every((call) => call[2] === 'secret')).toBe(true);
    expect(read).toHaveBeenCalledTimes(7);

    const edgeRead = vi.fn<ViewerCacheReader>(async () => bytesOfSize(1));
    const edgeCache = new ViewerImageCache({ read: edgeRead });
    edgeCache.setWindow('comic.zip', 'secret', paths, 0);
    await flush();
    const edgeRequested = edgeRead.mock.calls.map((call) => call[1]).sort();
    expect(edgeRequested).toEqual([
      'pages/1.png',
      'pages/2.png',
      'pages/3.png',
      'pages/4.png',
    ]);
  });

  it('keeps only the five most recently used images and reads evicted images again', async () => {
    const read = vi.fn<ViewerCacheReader>(async () => bytesOfSize(1));
    const cache = new ViewerImageCache({ read });
    const paths = imagePaths(7);

    for (let index = 0; index < 6; index += 1) {
      await cache.load('comic.zip', paths[index], null);
    }

    expect(cache.peek('comic.zip', paths[0], null)).toBeNull();
    for (let index = 1; index < 6; index += 1) {
      expect(cache.peek('comic.zip', paths[index], null)).not.toBeNull();
    }

    await cache.load('comic.zip', paths[0], null);
    expect(read).toHaveBeenCalledTimes(7);
    expect(cache.peek('comic.zip', paths[0], null)).not.toBeNull();
    expect(cache.peek('comic.zip', paths[1], null)).toBeNull();
  });

  it('evicts the oldest image when the total byte limit is reached', async () => {
    const sizes: Record<string, number> = {
      'a.png': 4,
      'b.png': 4,
      'c.png': 4,
    };
    const read = vi.fn<ViewerCacheReader>(async (_archive, entry) =>
      bytesOfSize(sizes[entry]),
    );
    const cache = new ViewerImageCache({ read, maxEntries: 5, maxBytes: 10 });

    await cache.load('comic.zip', 'a.png', null);
    await cache.load('comic.zip', 'b.png', null);
    expect(cache.peek('comic.zip', 'a.png', null)).not.toBeNull();
    await cache.load('comic.zip', 'c.png', null);

    expect(cache.peek('comic.zip', 'a.png', null)).toBeNull();
    expect(cache.peek('comic.zip', 'b.png', null)).not.toBeNull();
    expect(cache.peek('comic.zip', 'c.png', null)).not.toBeNull();

    await cache.load('comic.zip', 'a.png', null);
    expect(read).toHaveBeenCalledTimes(4);
    expect(cache.peek('comic.zip', 'a.png', null)).not.toBeNull();
    expect(cache.peek('comic.zip', 'b.png', null)).toBeNull();
  });

  it('evicts the oldest image when the default 100MB total limit is reached', async () => {
    const fortyMb = 40 * 1024 * 1024;
    const read = vi.fn<ViewerCacheReader>(async () => new Uint8Array(fortyMb));
    const cache = new ViewerImageCache({ read });

    await cache.load('comic.zip', 'a.png', null);
    await cache.load('comic.zip', 'b.png', null);
    await cache.load('comic.zip', 'c.png', null);

    expect(cache.peek('comic.zip', 'a.png', null)).toBeNull();
    expect(cache.peek('comic.zip', 'b.png', null)).not.toBeNull();
    expect(cache.peek('comic.zip', 'c.png', null)).not.toBeNull();

    await cache.load('comic.zip', 'a.png', null);
    expect(read).toHaveBeenCalledTimes(4);
    expect(cache.peek('comic.zip', 'a.png', null)).not.toBeNull();
  });

  it('removes a cached image when displaying it fails', async () => {
    const read = vi.fn<ViewerCacheReader>(async () => bytesOfSize(1));
    const cache = new ViewerImageCache({ read });

    await cache.load('comic.zip', 'broken.png', null);
    expect(cache.peek('comic.zip', 'broken.png', null)).not.toBeNull();
    cache.invalidate('comic.zip', 'broken.png', null);
    expect(cache.peek('comic.zip', 'broken.png', null)).toBeNull();

    await cache.load('comic.zip', 'broken.png', null);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('keeps an image prefetched through load without viewing it', async () => {
    const read = vi.fn<ViewerCacheReader>(async () => bytesOfSize(1));
    const cache = new ViewerImageCache({ read });

    await cache.load('comic.zip', 'pages/1.png', null, { viewed: false });
    expect(cache.peek('comic.zip', 'pages/1.png', null)).not.toBeNull();
  });

  it('shows an image larger than 100MB without keeping it in the cache', async () => {
    const oversized = new Uint8Array(MAX_CACHE_BYTES + 1);
    const read = vi.fn<ViewerCacheReader>(async (_archive, entry) =>
      entry === 'huge.png' ? oversized : bytesOfSize(1),
    );
    const cache = new ViewerImageCache({ read });

    expect(await cache.load('comic.zip', 'huge.png', null)).toBe(oversized);
    expect(cache.peek('comic.zip', 'huge.png', null)).toBeNull();

    await cache.load('comic.zip', 'small.png', null);
    expect(cache.peek('comic.zip', 'small.png', null)).not.toBeNull();

    expect(await cache.load('comic.zip', 'huge.png', null)).toBe(oversized);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('removes failed prefetch entries without blocking other images', async () => {
    const read = vi.fn<ViewerCacheReader>(async (_archive, entry) => {
      if (entry === 'pages/3.png') throw new Error('손상된 이미지');
      return bytesOfSize(1);
    });
    const cache = new ViewerImageCache({ read });
    const paths = imagePaths(5);

    cache.setWindow('comic.zip', null, paths, 1);
    await flush();

    expect(cache.peek('comic.zip', 'pages/3.png', null)).toBeNull();
    expect(cache.peek('comic.zip', 'pages/2.png', null)).not.toBeNull();
    expect(cache.peek('comic.zip', 'pages/1.png', null)).not.toBeNull();

    await expect(cache.load('comic.zip', 'pages/3.png', null)).rejects.toThrow(
      '손상된 이미지',
    );
    expect(
      read.mock.calls.filter((call) => call[1] === 'pages/3.png'),
    ).toHaveLength(2);
    await expect(cache.load('comic.zip', 'pages/4.png', null)).resolves.toEqual(
      bytesOfSize(1),
    );
  });

  it('discards stale prefetch results when the window moves on', async () => {
    const pending: ReturnType<typeof deferred<Uint8Array>>[] = [];
    const read = vi.fn<ViewerCacheReader>(() => {
      const next = deferred<Uint8Array>();
      pending.push(next);
      return next.promise;
    });
    const cache = new ViewerImageCache({ read, maxEntries: 10 });
    const paths = imagePaths(30);

    cache.setWindow('comic.zip', null, paths, 4);
    expect(read).toHaveBeenCalledTimes(7);

    cache.setWindow('comic.zip', null, paths, 20);
    // 앞선 창의 읽기가 끝나기 전에는 동시에 시작하는 읽기 요청 수가 한도를 넘지 않는다.
    expect(read).toHaveBeenCalledTimes(7);

    for (const item of pending) item.resolve(bytesOfSize(1));
    await flush();

    for (let index = 1; index <= 7; index += 1) {
      expect(cache.peek('comic.zip', paths[index], null)).toBeNull();
    }
    expect(read).toHaveBeenCalledTimes(14);
    const nextWindow = read.mock.calls.slice(7).map((call) => call[1]).sort();
    expect(nextWindow).toEqual(
      Array.from({ length: 7 }, (_, index) => `pages/${18 + index}.png`).sort(),
    );

    for (const item of pending.slice(7)) item.resolve(bytesOfSize(1));
    await flush();
    for (let index = 17; index <= 23; index += 1) {
      expect(cache.peek('comic.zip', paths[index], null)).not.toBeNull();
    }
  });

  it('keeps concurrent reads and retained entries bounded during rapid navigation', async () => {
    const paths = imagePaths(100);

    const stuckRead = vi.fn<ViewerCacheReader>(() => new Promise<Uint8Array>(() => {}));
    const stuckCache = new ViewerImageCache({ read: stuckRead });
    for (let center = 0; center < 100; center += 1) {
      stuckCache.setWindow('comic.zip', null, paths, center);
    }
    expect(stuckRead).toHaveBeenCalledTimes(7);

    const fastRead = vi.fn<ViewerCacheReader>(async () => bytesOfSize(1));
    const fastCache = new ViewerImageCache({ read: fastRead });
    for (let center = 0; center < 100; center += 1) {
      fastCache.setWindow('comic.zip', null, paths, center);
    }
    await flush();

    expect(fastRead.mock.calls.length).toBeLessThanOrEqual(14);
    const retained = paths.filter(
      (path) => fastCache.peek('comic.zip', path, null) !== null,
    );
    expect(retained.length).toBeLessThanOrEqual(MAX_CACHED_IMAGES);
    for (let index = 96; index < 100; index += 1) {
      expect(fastCache.peek('comic.zip', paths[index], null)).not.toBeNull();
    }
  });
});
