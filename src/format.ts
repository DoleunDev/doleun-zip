export function archiveDisplayName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : path;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function defaultExtractDestination(archivePath: string): string {
  const separator = Math.max(archivePath.lastIndexOf('\\'), archivePath.lastIndexOf('/'));
  const directory = separator >= 0 ? archivePath.slice(0, separator + 1) : '';
  const fileName = separator >= 0 ? archivePath.slice(separator + 1) : archivePath;
  let stem = fileName;
  if (fileName.toLowerCase().endsWith('.tar.gz')) {
    stem = fileName.slice(0, -7);
  } else {
    const dot = fileName.lastIndexOf('.');
    stem = dot > 0 ? fileName.slice(0, dot) : fileName;
  }
  return `${directory}${stem}`;
}

export function directoryName(path: string): string {
  const separator = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'));
  return separator >= 0 ? path.slice(0, separator + 1) : '';
}

export function parentFolderName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  const separator = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
  const parent = separator >= 0 ? trimmed.slice(0, separator) : '';
  return archiveDisplayName(parent);
}

export function joinPath(directory: string, fileName: string): string {
  if (directory.length === 0) return fileName;
  if (directory.endsWith('\\') || directory.endsWith('/')) return `${directory}${fileName}`;
  const separator = directory.includes('\\') ? '\\' : '/';
  return `${directory}${separator}${fileName}`;
}

export function fileStem(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.tar.gz')) return fileName.slice(0, -7);
  const dot = fileName.lastIndexOf('.');
  return dot > 0 ? fileName.slice(0, dot) : fileName;
}

export function isArchiveName(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower.endsWith('.tar.gz')) return true;
  if (/\.(zip|7z|rar|tar|gz|z01|001)$/.test(lower)) return true;
  if (/\.part\d+\.rar$/.test(lower)) return true;
  return false;
}
