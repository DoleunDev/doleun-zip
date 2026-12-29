import type { PathInfo } from './contract';
import { directoryName, fileStem, parentFolderName } from './format';

export interface ZipDialogTarget {
  sources: string[];
  parentDir: string;
  defaultName: string;
}

const INVALID_FILE_NAME_CHARS = /[<>:"/\\|?*\u0000-\u001f]/;

function safeZipStem(raw: string, fallback: string): string {
  const cleaned = raw
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
    .trim()
    .replace(/[. ]+$/g, '');
  return cleaned.length > 0 ? cleaned : fallback;
}

export function isInvalidZipFileName(name: string): boolean {
  return (
    name.length === 0 ||
    name === '.' ||
    name === '..' ||
    INVALID_FILE_NAME_CHARS.test(name) ||
    /[. ]$/.test(name) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name)
  );
}

export function finalZipFileName(trimmedName: string): string {
  return /\.zip$/i.test(trimmedName) ? trimmedName : `${trimmedName}.zip`;
}

export type ZipDialogValidation =
  | { ok: true; finalName: string }
  | { ok: false; error: string };

export type ZipSplitChoice = 'none' | '1gb' | '2gb' | '4gb' | 'custom';

export const ZIP_SPLIT_OPTIONS: { value: ZipSplitChoice; label: string }[] = [
  { value: 'none', label: '분할 안 함' },
  { value: '1gb', label: '1GB' },
  { value: '2gb', label: '2GB' },
  { value: '4gb', label: '4GB' },
  { value: 'custom', label: '직접 입력' },
];

export const ZIP_SPLIT_INVALID_MESSAGE =
  '분할 크기는 1~4096 사이의 정수(MB)로 입력해 주세요.';

const SPLIT_MIB = 1024 * 1024;
const PRESET_SPLIT_MB: Record<Exclude<ZipSplitChoice, 'custom'>, number | null> = {
  none: null,
  '1gb': 1024,
  '2gb': 2048,
  '4gb': 4096,
};

export type ZipSplitValidation =
  | { ok: true; splitSizeBytes: number | null }
  | { ok: false; error: string };

export function validateZipSplitInput(
  choice: ZipSplitChoice,
  customMb: string,
): ZipSplitValidation {
  if (choice !== 'custom') {
    const megabytes = PRESET_SPLIT_MB[choice];
    return { ok: true, splitSizeBytes: megabytes === null ? null : megabytes * SPLIT_MIB };
  }
  const trimmed = customMb.trim();
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, error: ZIP_SPLIT_INVALID_MESSAGE };
  }
  const megabytes = Number(trimmed);
  if (!Number.isInteger(megabytes) || megabytes < 1 || megabytes > 4096) {
    return { ok: false, error: ZIP_SPLIT_INVALID_MESSAGE };
  }
  return { ok: true, splitSizeBytes: megabytes * SPLIT_MIB };
}

export function validateZipDialogInput(
  rawName: string,
  password: string,
  passwordConfirm: string,
): ZipDialogValidation {
  const trimmedName = rawName.trim();
  if (trimmedName.length === 0) {
    return { ok: false, error: '압축 파일 이름을 입력해 주세요.' };
  }
  if (isInvalidZipFileName(trimmedName)) {
    return { ok: false, error: '사용할 수 없는 문자가 있거나 올바르지 않은 이름입니다.' };
  }
  if (password !== passwordConfirm) {
    return { ok: false, error: '비밀번호가 일치하지 않습니다.' };
  }
  return { ok: true, finalName: finalZipFileName(trimmedName) };
}

export function zipDialogTargetForInfos(infos: PathInfo[]): ZipDialogTarget {
  const first = infos[0];
  let stem: string;
  if (infos.length === 1 && first.isDir) {
    stem = safeZipStem(first.name, 'archive');
  } else if (infos.length > 1) {
    stem = safeZipStem(parentFolderName(first.path), 'archive');
  } else {
    stem = safeZipStem(fileStem(first.name), 'archive');
  }
  return {
    sources: infos.map((info) => info.path),
    parentDir: directoryName(first.path),
    defaultName: `${stem}.zip`,
  };
}

export function revealTargetForOutput(outputPath: string): string {
  const dir = directoryName(outputPath).replace(/[\\/]+$/, '');
  return dir.length > 0 ? dir : outputPath;
}
