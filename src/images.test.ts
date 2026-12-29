import { describe, expect, it } from 'vitest';
import { defaultExtractDestination, extractHereDestination } from './format';
import { imageMimeType, isImageName } from './images';
import { DEFAULT_SETTINGS, normalizeSettings } from './settings';

describe('image formats', () => {
  it('recognizes JPEG, PNG, GIF, WebP, and BMP names case-insensitively', () => {
    const expected: Record<string, string> = {
      '001.jpg': 'image/jpeg',
      '002.JPEG': 'image/jpeg',
      '003.png': 'image/png',
      '004.gif': 'image/gif',
      '005.webp': 'image/webp',
      '006.BMP': 'image/bmp',
    };
    for (const [name, mime] of Object.entries(expected)) {
      expect(isImageName(name), name).toBe(true);
      expect(imageMimeType(name), name).toBe(mime);
    }
  });

  it('rejects non-image entries', () => {
    for (const name of [
      'readme.md',
      'archive.zip',
      'noext',
      'folder.png/file',
      '.png',
      'a.constructor',
    ]) {
      expect(isImageName(name), name).toBe(false);
    }
  });
});

describe('settings normalization', () => {
  it('defaults unknown or missing values', () => {
    expect(normalizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(
      normalizeSettings({
        theme: 'purple',
        completionAction: 'explode',
        doublePageDirection: 'diagonal',
        keepZoomRotationOnPageTurn: 'yes',
      }),
    ).toEqual(DEFAULT_SETTINGS);
  });

  it('keeps valid theme, completion action, and double-page direction values', () => {
    expect(
      normalizeSettings({
        theme: 'dark',
        completionAction: 'open_folder',
        doublePageDirection: 'right_to_left',
        defaultViewMode: 'double',
        defaultFitMode: 'width',
        openViewerFullscreen: true,
      }),
    ).toEqual({
      theme: 'dark',
      completionAction: 'open_folder',
      doublePageDirection: 'right_to_left',
      defaultViewMode: 'double',
      defaultFitMode: 'width',
      openViewerFullscreen: true,
      fileAssociation: true,
      autoUpdate: true,
      keepZoomRotationOnPageTurn: true,
    });
    expect(normalizeSettings({ theme: 'dark', completionAction: 'open_folder' })).toEqual({
      theme: 'dark',
      completionAction: 'open_folder',
      doublePageDirection: 'left_to_right',
      defaultViewMode: 'single',
      defaultFitMode: 'height',
      openViewerFullscreen: false,
      fileAssociation: true,
      autoUpdate: true,
      keepZoomRotationOnPageTurn: true,
    });
    expect(
      normalizeSettings({
        defaultViewMode: 'grid',
        defaultFitMode: 'stretch',
        openViewerFullscreen: 'yes',
      }),
    ).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings({ fileAssociation: false })).toEqual({
      ...DEFAULT_SETTINGS,
      fileAssociation: false,
    });
    expect(normalizeSettings({ autoUpdate: false })).toEqual({
      ...DEFAULT_SETTINGS,
      autoUpdate: false,
    });
    expect(normalizeSettings({ keepZoomRotationOnPageTurn: false })).toEqual({
      ...DEFAULT_SETTINGS,
      keepZoomRotationOnPageTurn: false,
    });
    expect(DEFAULT_SETTINGS.autoUpdate).toBe(true);
    expect(DEFAULT_SETTINGS.keepZoomRotationOnPageTurn).toBe(true);
    expect(DEFAULT_SETTINGS.defaultViewMode).toBe('single');
    expect(DEFAULT_SETTINGS.defaultFitMode).toBe('height');
    expect(DEFAULT_SETTINGS.openViewerFullscreen).toBe(false);
  });
});

describe('extract destinations', () => {
  it('extracts to the archive folder or to a folder named after the archive', () => {
    expect(extractHereDestination('C:\\Users\\tester\\Downloads\\만화.zip')).toBe(
      'C:\\Users\\tester\\Downloads',
    );
    expect(extractHereDestination('C:\\만화.zip')).toBe('C:\\');
    expect(defaultExtractDestination('C:\\Users\\tester\\Downloads\\만화.zip')).toBe(
      'C:\\Users\\tester\\Downloads\\만화',
    );
  });
});
