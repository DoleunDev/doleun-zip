import { describe, expect, it } from 'vitest';
import {
  finalZipFileName,
  isInvalidZipFileName,
  revealTargetForOutput,
  validateZipDialogInput,
  validateZipSplitInput,
  ZIP_SPLIT_INVALID_MESSAGE,
  ZIP_SPLIT_OPTIONS,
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

  it('validates the ZIP name and matching passwords before creating a request', () => {
    expect(validateZipDialogInput('', '', '')).toEqual({
      ok: false,
      error: '압축 파일 이름을 입력해 주세요.',
    });
    expect(validateZipDialogInput('bad:name', '', '')).toEqual({
      ok: false,
      error: '사용할 수 없는 문자가 있거나 올바르지 않은 이름입니다.',
    });
    expect(validateZipDialogInput('새이름', 'a', 'b')).toEqual({
      ok: false,
      error: '비밀번호가 일치하지 않습니다.',
    });
    expect(validateZipDialogInput('새이름', 'a', 'a')).toEqual({ ok: true, finalName: '새이름.zip' });
  });

  it('offers split sizes and validates custom MB input', () => {
    expect(ZIP_SPLIT_OPTIONS.map((option) => option.label)).toEqual([
      '분할 안 함',
      '1GB',
      '2GB',
      '4GB',
      '직접 입력',
    ]);
    expect(validateZipSplitInput('none', '')).toEqual({ ok: true, splitSizeBytes: null });
    expect(validateZipSplitInput('1gb', '')).toEqual({
      ok: true,
      splitSizeBytes: 1024 * 1024 * 1024,
    });
    expect(validateZipSplitInput('2gb', '')).toEqual({
      ok: true,
      splitSizeBytes: 2048 * 1024 * 1024,
    });
    expect(validateZipSplitInput('4gb', '')).toEqual({
      ok: true,
      splitSizeBytes: 4096 * 1024 * 1024,
    });
    expect(validateZipSplitInput('custom', '100')).toEqual({
      ok: true,
      splitSizeBytes: 100 * 1024 * 1024,
    });
    for (const invalid of ['', '0', '4097', '1.5', 'abc', '-1']) {
      expect(validateZipSplitInput('custom', invalid)).toEqual({
        ok: false,
        error: ZIP_SPLIT_INVALID_MESSAGE,
      });
    }
  });

  it('reveals the folder that contains the created ZIP file', () => {
    expect(revealTargetForOutput('C:\\Downloads\\만화.zip')).toBe('C:\\Downloads');
  });
});
