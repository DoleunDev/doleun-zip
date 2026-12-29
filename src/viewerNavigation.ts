export type PageInputResult =
  | { ok: true; index: number }
  | { ok: false; message: string };

export function parsePageInput(raw: string, totalPages: number): PageInputResult {
  const trimmed = raw.trim();
  const message = `1~${totalPages} 사이의 쪽 번호를 입력해 주세요.`;
  if (!/^\d+$/.test(trimmed)) return { ok: false, message };
  const page = Number(trimmed);
  if (!Number.isSafeInteger(page) || page < 1 || page > totalPages) {
    return { ok: false, message };
  }
  return { ok: true, index: page - 1 };
}
