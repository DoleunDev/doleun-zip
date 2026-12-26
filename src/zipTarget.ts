import type { PathInfo } from './contract';
import { directoryName, fileStem, parentFolderName } from './format';

export interface ZipDialogTarget {
  sources: string[];
  parentDir: string;
  defaultName: string;
}

const INVALID_FILE_NAME_CHARS = /[<>:"/\\|?*\u0000-\u001f]/;

export function safeZipStem(raw: string, fallback: string): string {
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
