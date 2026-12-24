const IMAGE_MIME_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
};

export function imageExtension(name: string): string | null {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return null;
  return name.slice(dot + 1).toLowerCase();
}

export function isImageName(name: string): boolean {
  const extension = imageExtension(name);
  return extension !== null && extension in IMAGE_MIME_TYPES;
}

export function imageMimeType(name: string): string {
  const extension = imageExtension(name);
  return extension && extension in IMAGE_MIME_TYPES
    ? IMAGE_MIME_TYPES[extension]
    : 'application/octet-stream';
}
