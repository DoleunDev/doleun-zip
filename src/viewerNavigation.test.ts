import { describe, expect, it } from 'vitest';
import { parsePageInput } from './viewerNavigation';

describe('parsePageInput', () => {
  it('converts a valid 1-based page number to a zero-based index', () => {
    expect(parsePageInput('1', 120)).toEqual({ ok: true, index: 0 });
    expect(parsePageInput('3', 120)).toEqual({ ok: true, index: 2 });
    expect(parsePageInput('120', 120)).toEqual({ ok: true, index: 119 });
    expect(parsePageInput(' 42 ', 120)).toEqual({ ok: true, index: 41 });
    expect(parsePageInput('007', 120)).toEqual({ ok: true, index: 6 });
  });

  it('rejects out-of-range, non-integer and non-numeric values with a Korean message', () => {
    for (const value of ['0', '121', '-1', '1.5', 'abc', '', ' ', '1e2', '+3']) {
      expect(parsePageInput(value, 120)).toEqual({
        ok: false,
        message: '1~120 사이의 쪽 번호를 입력해 주세요.',
      });
    }
  });

  it('uses the current total in the error message', () => {
    expect(parsePageInput('7', 6)).toEqual({
      ok: false,
      message: '1~6 사이의 쪽 번호를 입력해 주세요.',
    });
    expect(parsePageInput('1', 0)).toEqual({
      ok: false,
      message: '1~0 사이의 쪽 번호를 입력해 주세요.',
    });
  });
});
