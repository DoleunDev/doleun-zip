import { describe, expect, it } from 'vitest';
import type { ArchiveEntry } from './contract';
import { collectAllImages, compareArchivePaths } from './imageOrder';

function file(path: string): ArchiveEntry {
  return { path, isDir: false, size: 10 };
}

function dir(path: string): ArchiveEntry {
  return { path, isDir: true, size: 0 };
}

describe('overall image order', () => {
  it('sorts by folder then file name with natural numbers and ignores non-images', () => {
    const entries = [
      file('z.png'),
      file('vol10/2.png'),
      dir('vol10'),
      file('vol10/10.png'),
      file('vol10/1.png'),
      file('vol10/note.txt'),
      dir('vol2'),
      file('vol2/10.png'),
      file('vol2/2.png'),
      file('vol2/1.png'),
      file('cover.png'),
    ];

    expect(collectAllImages(entries).map((image) => image.path)).toEqual([
      'cover.png',
      'vol2/1.png',
      'vol2/2.png',
      'vol2/10.png',
      'vol10/1.png',
      'vol10/2.png',
      'vol10/10.png',
      'z.png',
    ]);
    expect(collectAllImages(entries)[0].name).toBe('cover.png');
  });

  it('compares paths by folder segments before file name', () => {
    expect(compareArchivePaths('a/10.png', 'a/2.png')).toBeGreaterThan(0);
    expect(compareArchivePaths('b/1.png', 'a/99.png')).toBeGreaterThan(0);
    expect(compareArchivePaths('same/1.png', 'same/1.png')).toBe(0);
  });
});
