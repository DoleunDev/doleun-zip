import { describe, expect, it } from 'vitest';
import { viewerFolderLabel } from './format';

describe('viewer status folder label', () => {
  it('shows the folder path, and 루트 for images at the archive root', () => {
    expect(viewerFolderLabel('1권/001화/001.jpg')).toBe('1권/001화');
    expect(viewerFolderLabel('folder/image.png')).toBe('folder');
    expect(viewerFolderLabel('cover.jpg')).toBe('루트');
    expect(viewerFolderLabel('folder\\image.png')).toBe('folder');
  });
});
