import { describe, expect, it } from 'vitest';
import {
  finalZipFileName,
  isInvalidZipFileName,
  revealTargetForOutput,
  zipDialogTargetForInfos,
} from './zipTarget';

describe('ZIP dialog target', () => {
  it('uses the folder name for a single folder and the parent folder name for several items', () => {
    expect(
      zipDialogTargetForInfos([
        { path: 'C:\\Downloads\\만화', name: '만화', isDir: true },
      ]),
    ).toEqual({
      sources: ['C:\\Downloads\\만화'],
      parentDir: 'C:\\Downloads\\',
      defaultName: '만화.zip',
    });

    expect(
      zipDialogTargetForInfos([
        { path: 'C:\\Downloads\\parent\\첫.txt', name: '첫.txt', isDir: false },
        { path: 'C:\\Downloads\\parent\\둘.txt', name: '둘.txt', isDir: false },
      ]),
    ).toEqual({
      sources: ['C:\\Downloads\\parent\\첫.txt', 'C:\\Downloads\\parent\\둘.txt'],
      parentDir: 'C:\\Downloads\\parent\\',
      defaultName: 'parent.zip',
    });
  });

  it('uses the file stem for a single file and adds the zip extension once', () => {
    expect(
      zipDialogTargetForInfos([
        { path: 'C:\\Downloads\\memo.txt', name: 'memo.txt', isDir: false },
      ]).defaultName,
    ).toBe('memo.zip');
    expect(finalZipFileName('새이름')).toBe('새이름.zip');
    expect(finalZipFileName('새이름.ZIP')).toBe('새이름.ZIP');
  });

  it('rejects invalid ZIP names', () => {
    expect(isInvalidZipFileName('')).toBe(true);
    expect(isInvalidZipFileName('bad:name')).toBe(true);
    expect(isInvalidZipFileName('con')).toBe(true);
    expect(isInvalidZipFileName('만화 (1).zip')).toBe(false);
  });

  it('reveals the folder that contains the created ZIP file', () => {
    expect(revealTargetForOutput('C:\\Downloads\\만화.zip')).toBe('C:\\Downloads');
  });
});
