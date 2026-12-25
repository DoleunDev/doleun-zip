import type { ArchiveEntry } from './contract';
import { archiveDisplayName } from './format';
import { isImageName } from './images';

export interface OrderedImage {
  path: string;
  name: string;
}

function compareSegment(a: string, b: string): number {
  const natural = a.localeCompare(b, 'ko', { numeric: true, sensitivity: 'base' });
  return natural !== 0 ? natural : a.localeCompare(b);
}

/** 압축 파일 안의 전체 경로를 폴더명 → 파일명 순서의 자연 정렬로 비교한다. */
export function compareArchivePaths(a: string, b: string): number {
  const aSegments = a.split('/').filter(Boolean);
  const bSegments = b.split('/').filter(Boolean);
  const shared = Math.min(aSegments.length, bSegments.length);
  for (let index = 0; index < shared; index += 1) {
    const compared = compareSegment(aSegments[index], bSegments[index]);
    if (compared !== 0) return compared;
  }
  return aSegments.length - bSegments.length;
}

/** 폴더 구분 없이 압축 파일 안의 모든 이미지를 전체 이미지 순서로 모은다. */
export function collectAllImages(entries: ArchiveEntry[]): OrderedImage[] {
  return entries
    .filter((entry) => !entry.isDir && isImageName(entry.path))
    .map((entry) => ({ path: entry.path, name: archiveDisplayName(entry.path) }))
    .sort((a, b) => compareArchivePaths(a.path, b.path));
}
