import type { ArchiveEntry } from './contract';

export interface FolderChild {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
}

function compareText(a: string, b: string): number {
  return a.localeCompare(b, 'ko', { numeric: true, sensitivity: 'base' });
}

export function listChildren(entries: ArchiveEntry[], currentDir: string[]): FolderChild[] {
  const prefix = currentDir.join('/');
  const byPath = new Map<string, FolderChild>();

  for (const entry of entries) {
    const rest = prefix ? (entry.path.startsWith(`${prefix}/`) ? entry.path.slice(prefix.length + 1) : null) : entry.path;
    if (rest === null || rest === '') continue;

    const slash = rest.indexOf('/');
    if (slash >= 0) {
      const name = rest.slice(0, slash);
      const path = prefix ? `${prefix}/${name}` : name;
      if (!byPath.has(path)) {
        byPath.set(path, { name, path, isDir: true, size: 0 });
      }
    } else {
      const existing = byPath.get(entry.path);
      if (existing) {
        existing.isDir = existing.isDir || entry.isDir;
        existing.size = Math.max(existing.size, entry.size);
      } else {
        byPath.set(entry.path, {
          name: rest,
          path: entry.path,
          isDir: entry.isDir,
          size: entry.size,
        });
      }
    }
  }

  return [...byPath.values()].sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return compareText(a.name, b.name);
  });
}
