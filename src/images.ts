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

function imageType(name: string): string | undefined {
  const extension = imageExtension(name);
  if (extension === null || !Object.hasOwn(IMAGE_MIME_TYPES, extension)) return undefined;
  return IMAGE_MIME_TYPES[extension];
}

export function isImageName(name: string): boolean {
  return imageType(name) !== undefined;
}

export function imageMimeType(name: string): string {
  return imageType(name) ?? 'application/octet-stream';
}
