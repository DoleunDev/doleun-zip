// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Gateway } from './contract';
import { Viewer } from './Viewer';
import { MAX_CACHE_BYTES } from './viewerCache';

const IMAGES = [
  { path: 'pages/1.png', name: '1.png' },
  { path: 'pages/2.png', name: '2.png' },
];

function createGateway(read: (entryPath: string) => Promise<Uint8Array>): Gateway {
  return {
    readArchiveEntry: (_archivePath: string, entryPath: string) => read(entryPath),
  } as unknown as Gateway;
}

function renderViewer(gateway: Gateway, images = IMAGES) {
  return render(
    <Viewer
      gateway={gateway}
      archivePath="comic.zip"
      password={null}
      images={images}
      startIndex={0}
      doublePageDirection="left_to_right"
      initialMode="single"
      initialFitMode="width"
      initialFullscreen={false}
      onClose={() => undefined}
    />,
  );
}

describe('Viewer image cache integration', () => {
  let objectUrlCounter = 0;

  beforeEach(() => {
    objectUrlCounter = 0;
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => `blob:test-${(objectUrlCounter += 1)}`),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: vi.fn(),
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('displays an image larger than 100MB and reads it again after leaving', async () => {
    const oversized = new Uint8Array(MAX_CACHE_BYTES + 1);
    const read = vi.fn(async (entryPath: string) =>
      entryPath === 'pages/1.png' ? oversized : new Uint8Array(4),
    );
    renderViewer(createGateway(read));

    expect(await screen.findByRole('img', { name: '1.png' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(await screen.findByRole('img', { name: '2.png' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(await screen.findByRole('img', { name: '1.png' })).toBeInTheDocument();
    expect(read.mock.calls.filter(([entry]) => entry === 'pages/1.png').length).toBeGreaterThan(1);
  });

  it('removes an image from the cache when it fails to display', async () => {
    const read = vi.fn(async (_entryPath: string) => new Uint8Array(4));
    renderViewer(createGateway(read));

    const first = await screen.findByRole('img', { name: '1.png' });
    fireEvent.error(first);
    expect(await screen.findByRole('alert')).toHaveTextContent('이미지를 표시하지 못했습니다.');

    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(await screen.findByRole('img', { name: '2.png' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(await screen.findByRole('img', { name: '1.png' })).toBeInTheDocument();
    expect(read.mock.calls.filter(([entry]) => entry === 'pages/1.png')).toHaveLength(2);
  });
});
