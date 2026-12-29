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

interface RenderViewerOptions {
  startIndex?: number;
  menuOpen?: boolean;
  keepZoomRotationOnPageTurn?: boolean;
}

function renderViewer(gateway: Gateway, images = IMAGES, options: RenderViewerOptions = {}) {
  return render(
    <Viewer
      gateway={gateway}
      archivePath="comic.zip"
      password={null}
      images={images}
      startIndex={options.startIndex ?? 0}
      doublePageDirection="left_to_right"
      initialMode="single"
      initialFitMode="width"
      initialFullscreen={false}
      keepZoomRotationOnPageTurn={options.keepZoomRotationOnPageTurn ?? true}
      menuOpen={options.menuOpen}
      onClose={() => undefined}
    />,
  );
}

const FOLDER_IMAGES = [
  { path: 'a/a1.png', name: 'a1.png' },
  { path: 'a/a2.png', name: 'a2.png' },
  { path: 'a/a3.png', name: 'a3.png' },
  { path: 'b/b1.png', name: 'b1.png' },
  { path: 'b/b2.png', name: 'b2.png' },
  { path: 'c/c1.png', name: 'c1.png' },
];

async function expectViewerPage(position: string, imageName: string) {
  expect(await screen.findByRole('img', { name: imageName })).toBeInTheDocument();
  expect(screen.getByLabelText('페이지 위치')).toHaveTextContent(position);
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

  it('Home·End·PageUp·PageDown으로 폴더 첫·마지막 페이지와 이웃 폴더 첫 페이지로 이동한다', async () => {
    const read = vi.fn(async (_entryPath: string) => new Uint8Array(4));
    renderViewer(createGateway(read), FOLDER_IMAGES);
    await expectViewerPage('1 / 6', 'a1.png');

    fireEvent.keyDown(window, { key: 'End' });
    await expectViewerPage('3 / 6', 'a3.png');

    fireEvent.keyDown(window, { key: 'PageDown' });
    await expectViewerPage('4 / 6', 'b1.png');

    fireEvent.keyDown(window, { key: 'End' });
    await expectViewerPage('5 / 6', 'b2.png');

    fireEvent.keyDown(window, { key: 'PageDown' });
    await expectViewerPage('6 / 6', 'c1.png');

    fireEvent.keyDown(window, { key: 'PageDown' });
    await expectViewerPage('6 / 6', 'c1.png');

    fireEvent.keyDown(window, { key: 'PageUp' });
    await expectViewerPage('4 / 6', 'b1.png');

    fireEvent.keyDown(window, { key: 'Home' });
    await expectViewerPage('4 / 6', 'b1.png');

    fireEvent.keyDown(window, { key: 'PageUp' });
    await expectViewerPage('1 / 6', 'a1.png');

    fireEvent.keyDown(window, { key: 'End' });
    await expectViewerPage('3 / 6', 'a3.png');
  });

  it('같은 폴더 이미지가 이어지는 구간만 한 폴더로 보고 하위 폴더가 끼면 나눈다', async () => {
    const images = [
      { path: 'vol/1.png', name: 'vol-1.png' },
      { path: 'vol/2sub/x.png', name: 'sub-x.png' },
      { path: 'vol/3.png', name: 'vol-3.png' },
    ];
    const read = vi.fn(async (_entryPath: string) => new Uint8Array(4));
    renderViewer(createGateway(read), images, { startIndex: 2 });
    await expectViewerPage('3 / 3', 'vol-3.png');

    fireEvent.keyDown(window, { key: 'Home' });
    await expectViewerPage('3 / 3', 'vol-3.png');

    fireEvent.keyDown(window, { key: 'PageUp' });
    await expectViewerPage('2 / 3', 'sub-x.png');

    fireEvent.keyDown(window, { key: 'PageUp' });
    await expectViewerPage('1 / 3', 'vol-1.png');
  });

  it('조합키가 눌렸거나 메뉴가 열려 있으면 폴더 이동 단축키를 무시한다', async () => {
    const read = vi.fn(async (_entryPath: string) => new Uint8Array(4));
    const { unmount } = renderViewer(createGateway(read), FOLDER_IMAGES, { menuOpen: true });
    await expectViewerPage('1 / 6', 'a1.png');

    fireEvent.keyDown(window, { key: 'PageDown' });
    await expectViewerPage('1 / 6', 'a1.png');
    unmount();

    renderViewer(createGateway(read), FOLDER_IMAGES);
    await expectViewerPage('1 / 6', 'a1.png');
    fireEvent.keyDown(window, { key: 'PageDown', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'PageDown', shiftKey: true });
    await expectViewerPage('1 / 6', 'a1.png');

    fireEvent.keyDown(window, { key: 'PageDown' });
    await expectViewerPage('4 / 6', 'b1.png');
  });
});
