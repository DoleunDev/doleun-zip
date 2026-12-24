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
