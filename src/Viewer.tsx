import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type {
  DoublePageDirection,
  Gateway,
  ViewerFitMode,
  ViewerMode,
} from './contract';
import { Icon } from './Icon';
import { viewerFolderLabel } from './format';
import { imageMimeType } from './images';
import {
  ViewerImageCache,
  prefetchIndices,
  viewerCacheKey,
} from './viewerCache';
import { createWheelPager, normalizeWheelDelta } from './wheelPager';

export interface ViewerImage {
  path: string;
  name: string;
}

interface ViewerProps {
  gateway: Gateway;
  archivePath: string;
  password: string | null;
  images: ViewerImage[];
  startIndex: number;
  doublePageDirection: DoublePageDirection;
  initialMode: ViewerMode;
  initialFitMode: ViewerFitMode;
  initialFullscreen: boolean;
  menuOpen?: boolean;
  onClose: () => void;
  onPositionChange?: (position: { entryPath: string; page: number }) => void;
  topContent?: ReactNode;
}

type FitMode = ViewerFitMode;
type ViewMode = ViewerMode;

function shiftIndex(current: number, delta: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(Math.max(0, current + delta), total - 1);
}

function clampIndex(current: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(Math.max(0, current), total - 1);
}

function folderKey(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  const separator = normalized.lastIndexOf('/');
  return separator > 0 ? normalized.slice(0, separator) : '';
}

interface FolderBounds {
  start: number;
  end: number;
  previousStart: number | null;
  nextStart: number | null;
}

/** 전체 이미지 순서에서 같은 폴더 이미지가 이어지는 구간의 양끝과 이웃 구간 첫 페이지를 찾는다. */
function folderBounds(images: ViewerImage[], index: number): FolderBounds | null {
  if (images.length === 0) return null;
  const current = clampIndex(index, images.length);
  const key = folderKey(images[current].path);
  let start = current;
  while (start > 0 && folderKey(images[start - 1].path) === key) start -= 1;
  let end = current;
  while (end < images.length - 1 && folderKey(images[end + 1].path) === key) end += 1;
  let previousStart: number | null = null;
  if (start > 0) {
    const previousKey = folderKey(images[start - 1].path);
    previousStart = start - 1;
    while (
      previousStart > 0 &&
      folderKey(images[previousStart - 1].path) === previousKey
    ) {
      previousStart -= 1;
    }
  }
  const nextStart = end < images.length - 1 ? end + 1 : null;
  return { start, end, previousStart, nextStart };
}

interface ViewerPageProps {
  cache: ViewerImageCache;
  archivePath: string;
  password: string | null;
  image: ViewerImage;
  fitMode: FitMode;
  viewed: boolean;
  vertical: boolean;
  onMediaReady?: () => void;
}

type ViewerPageState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; url: string }
  | { status: 'error'; message: string };

function createImageUrl(bytes: Uint8Array, name: string): string {
  const data = new Uint8Array(bytes.byteLength);
  data.set(bytes);
  const blob = new Blob([data], { type: imageMimeType(name) });
  return URL.createObjectURL(blob);
}

function pageOffset(container: HTMLElement, pageIndex: number): number | null {
  const page = container.querySelector<HTMLElement>(`[data-page-index="${pageIndex}"]`);
  if (!page) return null;
  return page.getBoundingClientRect().top - container.getBoundingClientRect().top;
}

function ViewerPage({
  cache,
  archivePath,
  password,
  image,
  fitMode,
  viewed,
  vertical,
  onMediaReady,
}: ViewerPageProps) {
  const mediaReadyRef = useRef(onMediaReady);
  mediaReadyRef.current = onMediaReady;
  const [state, setState] = useState<ViewerPageState>({ status: 'idle' });
  const [imageLoaded, setImageLoaded] = useState(false);
  const urlRef = useRef<string | null>(null);
  const revokeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useLayoutEffect(() => {
    if (revokeTimerRef.current !== null) {
      clearTimeout(revokeTimerRef.current);
      revokeTimerRef.current = null;
    }
    let cancelled = false;
    const cached = cache.peek(archivePath, image.path, password);
    if (cached !== null) {
      if (urlRef.current === null) urlRef.current = createImageUrl(cached, image.name);
      setState({ status: 'ready', url: urlRef.current });
    } else {
      setState({ status: 'loading' });
      cache
        .load(archivePath, image.path, password, { viewed })
        .then((bytes) => {
          if (cancelled) return;
          if (urlRef.current === null) urlRef.current = createImageUrl(bytes, image.name);
          setState({ status: 'ready', url: urlRef.current });
        })
        .catch((caught: unknown) => {
          if (cancelled) return;
          setState({
            status: 'error',
            message: caught instanceof Error ? caught.message : '이미지를 읽지 못했습니다.',
          });
        });
    }
    return () => {
      cancelled = true;
      const urlToRevoke = urlRef.current;
      if (urlToRevoke !== null) {
        // StrictMode의 효과 재실행 직후에는 정리 예약을 취소해 미리 읽은 이미지 URL을 유지한다.
        revokeTimerRef.current = setTimeout(() => {
          URL.revokeObjectURL(urlToRevoke);
          revokeTimerRef.current = null;
          urlRef.current = null;
        }, 0);
      }
    };
    // ViewerPage는 요청 키마다 새로 마운트되므로 처음 한 번만 읽는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!viewed) return;
    cache.markViewed(archivePath, image.path, password);
  }, [archivePath, cache, image.path, password, viewed]);

  useEffect(() => {
    if (state.status === 'error') {
      mediaReadyRef.current?.();
    }
  }, [state]);

  // 세로 보기는 이미지 높이가 정해진 뒤에 자리 표시를 줄여야 스크롤 위치가 튀지 않는다.
  useLayoutEffect(() => {
    if (!imageLoaded) return;
    mediaReadyRef.current?.();
  }, [imageLoaded]);

  function handleDisplayError() {
    cache.invalidate(archivePath, image.path, password);
    if (urlRef.current !== null) {
      URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    }
    setState({ status: 'error', message: '이미지를 표시하지 못했습니다.' });
  }

  let placeholder: ReactNode = null;
  if (state.status === 'loading') {
    placeholder = <p className="viewer-status">불러오는 중…</p>;
  } else if (state.status === 'error') {
    placeholder = (
      <p className="viewer-status viewer-error" role="alert">
        {state.message}
      </p>
    );
  }

  const imageElement =
    state.status === 'ready' ? (
      <img
        className="viewer-image"
        data-fit={fitMode}
        src={state.url}
        alt={image.name}
        onLoad={vertical ? () => setImageLoaded(true) : () => mediaReadyRef.current?.()}
        onError={handleDisplayError}
      />
    ) : null;

  if (vertical) {
    const ready = state.status === 'ready';
    return (
      <div
        className="viewer-scroll-content"
        data-loaded={ready && imageLoaded ? 'true' : 'false'}
      >
        {ready ? imageElement : placeholder}
      </div>
    );
  }

  return (
    <>
      {placeholder}
      {imageElement}
    </>
  );
}

export function Viewer({
  gateway,
  archivePath,
  password,
  images,
  startIndex,
  doublePageDirection,
  initialMode,
  initialFitMode,
  initialFullscreen,
  menuOpen = false,
  onClose,
  onPositionChange,
  topContent,
}: ViewerProps) {
  const [index, setIndex] = useState(() => clampIndex(startIndex, images.length));
  const mode: ViewMode = initialMode;
  const fitMode: FitMode = initialFitMode;
  const [fullscreen, setFullscreen] = useState(initialFullscreen);
  const containerRef = useRef<HTMLElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const wheelPagerRef = useRef<ReturnType<typeof createWheelPager> | null>(null);
  if (wheelPagerRef.current === null) {
    wheelPagerRef.current = createWheelPager();
  }
  const wheelActionsRef = useRef<{ next: () => void; previous: () => void }>({
    next: () => undefined,
    previous: () => undefined,
  });
  const gatewayRef = useRef(gateway);
  gatewayRef.current = gateway;
  const cacheRef = useRef<ViewerImageCache | null>(null);
  if (cacheRef.current === null) {
    cacheRef.current = new ViewerImageCache({
      read: (targetArchive, entryPath, targetPassword) =>
        gatewayRef.current.readArchiveEntry(
          targetArchive,
          entryPath,
          targetPassword ?? undefined,
        ),
    });
  }
  const cache = cacheRef.current;
  const positionCallbackRef = useRef(onPositionChange);
  positionCallbackRef.current = onPositionChange;
  const verticalTargetRef = useRef<number | null>(null);
  const verticalPendingRef = useRef<Set<number> | null>(null);
  const verticalJumpRef = useRef<number | null>(null);
  const verticalRestoreRef = useRef<{ index: number; top: number } | null>(null);
  const verticalAnchorRef = useRef<{ index: number; top: number } | null>(null);
  const loadedPagesRef = useRef<Set<number>>(new Set());
  const programmaticScrollTopRef = useRef<number | null>(null);

  useEffect(() => {
    if (!initialFullscreen) return;
    const element = containerRef.current;
    if (!element || typeof element.requestFullscreen !== 'function') return;
    if (document.fullscreenElement) return;
    void element.requestFullscreen().catch(() => undefined);
  }, [initialFullscreen]);

  const current = images[index];
  const windowIndices = prefetchIndices(index, images.length);
  const windowStart = windowIndices[0] ?? 0;
  const windowEnd = windowIndices[windowIndices.length - 1] ?? -1;
  const spreadStart = mode === 'double' ? index - (index % 2) : index;
  const lastSpreadStart = Math.max(0, Math.floor((images.length - 1) / 2) * 2);
  const spreadImages =
    mode === 'double'
      ? [images[spreadStart], images[spreadStart + 1]].filter(
          (image): image is ViewerImage => image !== undefined,
        )
      : [];

  useEffect(() => {
    if (!current) return;
    positionCallbackRef.current?.({ entryPath: current.path, page: index + 1 });
  }, [current, index]);

  useEffect(() => {
    cache.setWindow(
      archivePath,
      password,
      images.map((image) => image.path),
      index,
    );
  }, [archivePath, cache, images, index, password]);

  function adjustVerticalScroll(delta: number) {
    if (Math.abs(delta) <= 0.5) return;
    const container = scrollRef.current;
    if (!container) return;
    container.scrollTop += delta;
    programmaticScrollTopRef.current = container.scrollTop;
  }

  function captureVerticalAnchor(pageIndex: number) {
    const container = scrollRef.current;
    if (!container) return null;
    const offset = pageOffset(container, pageIndex);
    if (offset === null) return null;
    const anchor = { index: pageIndex, top: offset };
    verticalAnchorRef.current = anchor;
    return anchor;
  }

  function scrollVerticalTo(pageIndex: number) {
    const container = scrollRef.current;
    if (!container) return;
    const delta = pageOffset(container, pageIndex);
    if (delta === null) return;
    container.scrollTop += delta;
    programmaticScrollTopRef.current = container.scrollTop;
  }

  useEffect(() => {
    if (mode !== 'vertical') {
      verticalTargetRef.current = null;
      verticalPendingRef.current = null;
      verticalAnchorRef.current = null;
      loadedPagesRef.current = new Set();
      programmaticScrollTopRef.current = null;
      return;
    }
    verticalTargetRef.current = index;
    const pending = new Set(
      prefetchIndices(index, images.length).filter(
        (pageIndex) => !loadedPagesRef.current.has(pageIndex),
      ),
    );
    verticalPendingRef.current = pending;
    programmaticScrollTopRef.current = null;
    scrollVerticalTo(index);
    if (images.length === 0 || pending.size === 0) {
      verticalTargetRef.current = null;
      verticalPendingRef.current = null;
      captureVerticalAnchor(index);
    }
    // 보기 모드는 뷰어를 열 때 정해지고 열려 있는 동안 바뀌지 않는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  function handleVerticalPageReady(pageIndex: number) {
    if (mode !== 'vertical') return;
    loadedPagesRef.current.add(pageIndex);
    const pending = verticalPendingRef.current;
    if (pending !== null) pending.delete(pageIndex);
    const target = verticalTargetRef.current;
    if (target !== null) {
      scrollVerticalTo(target);
      if (pending !== null && pending.size === 0) {
        verticalTargetRef.current = null;
        verticalPendingRef.current = null;
        captureVerticalAnchor(target);
      }
      return;
    }
    const anchor = verticalAnchorRef.current;
    if (anchor === null) return;
    const container = scrollRef.current;
    if (!container) return;
    const offset = pageOffset(container, anchor.index);
    if (offset === null) return;
    adjustVerticalScroll(offset - anchor.top);
  }

  function clearVerticalTarget() {
    if (verticalTargetRef.current === null) return;
    captureVerticalAnchor(verticalTargetRef.current);
    verticalTargetRef.current = null;
    verticalPendingRef.current = null;
    loadedPagesRef.current = new Set();
  }

  function goPrevious() {
    setIndex((value) => {
      if (mode === 'double') {
        const start = value - (value % 2);
        return Math.max(0, start - 2);
      }
      return shiftIndex(value, -1, images.length);
    });
  }

  function goNext() {
    setIndex((value) => {
      if (mode === 'double') {
        const start = value - (value % 2);
        return Math.min(lastSpreadStart, start + 2);
      }
      return shiftIndex(value, 1, images.length);
    });
  }

  function jumpTo(target: number) {
    const next = clampIndex(target, images.length);
    if (mode === 'vertical') {
      if (next === index) {
        verticalRestoreRef.current = null;
        scrollVerticalTo(next);
        return;
      }
      verticalJumpRef.current = next;
    }
    setIndex(next);
  }

  wheelActionsRef.current = { next: goNext, previous: goPrevious };

  useEffect(() => {
    if (mode === 'vertical') return undefined;
    const stage = stageRef.current;
    if (!stage) return undefined;
    function handleWheel(event: WheelEvent) {
      if (event.deltaY === 0) return;
      event.preventDefault();
      const delta = normalizeWheelDelta(event.deltaY, event.deltaMode);
      const step = wheelPagerRef.current?.push(delta, performance.now()) ?? 0;
      if (step > 0) wheelActionsRef.current.next();
      else if (step < 0) wheelActionsRef.current.previous();
    }
    stage.addEventListener('wheel', handleWheel, { passive: false });
    return () => stage.removeEventListener('wheel', handleWheel);
    // 보기 모드는 뷰어를 열 때 정해지고 열려 있는 동안 바뀌지 않는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  async function closeViewer() {
    if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
      try {
        await document.exitFullscreen();
      } catch {
        // 전체화면을 풀지 못해도 목록으로 돌아간다.
      }
    }
    setFullscreen(false);
    onClose();
  }

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        if (event.defaultPrevented) return;
        event.preventDefault();
        void closeViewer();
        return;
      }
      if (event.key === 'F11') {
        event.preventDefault();
        void toggleFullscreen();
        return;
      }
      if (
        event.key === 'Enter' &&
        event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey
      ) {
        event.preventDefault();
        if (event.repeat) return;
        if (fullscreen || document.fullscreenElement) return;
        void gatewayRef.current.toggleMaximizeWindow().catch(() => undefined);
        return;
      }
      const plainKey = !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey;
      if (plainKey && !menuOpen) {
        const bounds = folderBounds(images, index);
        let target: number | null = null;
        if (bounds !== null) {
          if (event.key === 'Home') target = bounds.start;
          else if (event.key === 'End') target = bounds.end;
          else if (event.key === 'PageUp') target = bounds.previousStart;
          else if (event.key === 'PageDown') target = bounds.nextStart;
        }
        if (target !== null) {
          event.preventDefault();
          jumpTo(target);
          return;
        }
      }
      if (mode === 'vertical') {
        clearVerticalTarget();
        return;
      }
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      if (mode === 'double' && doublePageDirection === 'right_to_left') {
        if (event.key === 'ArrowLeft') goNext();
        else goPrevious();
      } else if (event.key === 'ArrowLeft') {
        goPrevious();
      } else {
        goNext();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  function handleScroll() {
    if (mode !== 'vertical') return;
    const container = scrollRef.current;
    if (!container) return;
    if (verticalTargetRef.current !== null) return;
    if (programmaticScrollTopRef.current !== null) {
      const unchanged =
        Math.abs(container.scrollTop - programmaticScrollTopRef.current) <= 1;
      programmaticScrollTopRef.current = null;
      if (unchanged) return;
    }
    const pages = container.querySelectorAll<HTMLElement>('[data-page-index]');
    if (pages.length === 0) return;
    // 맨 아래 페이지는 스크롤이 끝까지 밀려 맨 위에 정확히 맞지 않을 수 있어
    // 화면 위쪽 1/4 지점에 걸친 페이지를 현재 페이지로 본다.
    const anchor = container.getBoundingClientRect().top + container.clientHeight * 0.25;
    let bestIndex = Number(pages[pages.length - 1].dataset.pageIndex ?? pages.length - 1);
    for (const page of pages) {
      const rect = page.getBoundingClientRect();
      if (rect.bottom > anchor) {
        const raw = Number(page.dataset.pageIndex);
        bestIndex = Number.isFinite(raw) ? raw : bestIndex;
        break;
      }
    }
    if (bestIndex !== index) {
      const anchor = captureVerticalAnchor(bestIndex);
      if (anchor !== null) verticalRestoreRef.current = anchor;
      setIndex(bestIndex);
    }
  }

  useLayoutEffect(() => {
    if (mode !== 'vertical') return;
    const target = verticalJumpRef.current;
    if (target === null || target !== index) return;
    verticalJumpRef.current = null;
    const container = scrollRef.current;
    if (!container) return;
    verticalRestoreRef.current = null;
    verticalTargetRef.current = target;
    scrollVerticalTo(target);
    const pending = new Set(
      prefetchIndices(target, images.length).filter(
        (pageIndex) =>
          container.querySelector(
            `[data-page-index="${pageIndex}"] .viewer-scroll-content[data-loaded="true"]`,
          ) === null,
      ),
    );
    verticalPendingRef.current = pending;
    if (pending.size === 0) {
      verticalTargetRef.current = null;
      verticalPendingRef.current = null;
      captureVerticalAnchor(target);
    }
  }, [index, images.length, mode]);

  useLayoutEffect(() => {
    if (mode !== 'vertical') return;
    const restore = verticalRestoreRef.current;
    if (restore === null) return;
    verticalRestoreRef.current = null;
    const container = scrollRef.current;
    if (!container) return;
    const offset = pageOffset(container, restore.index);
    if (offset === null) return;
    adjustVerticalScroll(offset - restore.top);
  }, [mode, index]);

  useEffect(() => {
    function handleFullscreenChange() {
      setFullscreen(Boolean(document.fullscreenElement));
    }
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
        void document.exitFullscreen().catch(() => undefined);
      }
    };
  }, []);

  async function toggleFullscreen() {
    const next = !fullscreen;
    try {
      if (next) {
        const element = containerRef.current;
        if (element && typeof element.requestFullscreen === 'function') {
          await element.requestFullscreen();
          setFullscreen(true);
        } else {
          // 전체화면 API가 없는 환경에서도 뷰어는 화면 전체를 채운다.
          setFullscreen(true);
        }
      } else {
        if (document.fullscreenElement) await document.exitFullscreen();
        setFullscreen(false);
      }
    } catch {
      setFullscreen(document.fullscreenElement !== null);
    }
  }

  let pageLabel = `${images.length === 0 ? 0 : index + 1} / ${images.length}`;
  if (mode === 'double' && images.length > 0) {
    const start = spreadStart;
    const end = Math.min(start + 2, images.length);
    pageLabel =
      start + 1 === end
        ? `${end} / ${images.length}`
        : `${start + 1}-${end} / ${images.length}`;
  }

  const reverseDouble = mode === 'double' && doublePageDirection === 'right_to_left';
  const leftIsNext = reverseDouble;
  const rightIsNext = !reverseDouble;

  const previousDisabled =
    mode === 'double' ? spreadStart === 0 : index === 0 || images.length === 0;
  const nextDisabled =
    mode === 'double'
      ? spreadStart >= lastSpreadStart || images.length === 0
      : index === images.length - 1 || images.length === 0;

  const statusImage = mode === 'double' ? (images[spreadStart] ?? current) : current;
  const folderLabel = statusImage ? viewerFolderLabel(statusImage.path) : '루트';
  const fileName = statusImage?.name ?? '';

  return (
    <section
      ref={containerRef}
      className="viewer"
      aria-label="내부 뷰어"
      data-fullscreen={fullscreen ? 'true' : 'false'}
    >
      {topContent ? <div className="viewer-top">{topContent}</div> : null}

      {mode === 'vertical' ? (
        <div className="viewer-stage" data-mode="vertical">
          <div
            ref={scrollRef}
            className="viewer-scroll"
            aria-label="세로 연속 스크롤"
            onScroll={handleScroll}
            onWheel={clearVerticalTarget}
            onTouchStart={clearVerticalTarget}
            onPointerDown={clearVerticalTarget}
          >
            {images.map((image, pageIndex) => (
              <div key={image.path} className="viewer-scroll-page" data-page-index={pageIndex}>
                {pageIndex >= windowStart && pageIndex <= windowEnd ? (
                  <ViewerPage
                    key={viewerCacheKey(archivePath, image.path, password)}
                    cache={cache}
                    archivePath={archivePath}
                    password={password}
                    image={image}
                    fitMode={fitMode}
                    viewed={pageIndex === index}
                    vertical
                    onMediaReady={() => handleVerticalPageReady(pageIndex)}
                  />

                ) : (
                  <div className="viewer-scroll-placeholder" aria-hidden="true" />
                )}
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div ref={stageRef} className="viewer-stage" data-mode={mode}>
          <button
            type="button"
            className="viewer-nav viewer-prev"
            aria-label={leftIsNext ? '다음 이미지' : '이전 이미지'}
            onClick={leftIsNext ? goNext : goPrevious}
            disabled={leftIsNext ? nextDisabled : previousDisabled}
          >
            <Icon icon={ChevronLeft} />
          </button>
          <div className="viewer-frame">
            {mode === 'double' ? (
              <div className="viewer-spread" data-direction={doublePageDirection}>
                {spreadImages.map((image) => (
                  <div key={image.path} className="viewer-slot">
                    <ViewerPage
                      key={viewerCacheKey(archivePath, image.path, password)}
                      cache={cache}
                      archivePath={archivePath}
                      password={password}
                      image={image}
                      fitMode={fitMode}
                      viewed
                      vertical={false}
                    />
                  </div>
                ))}
              </div>
            ) : current ? (
              <ViewerPage
                key={viewerCacheKey(archivePath, current.path, password)}
                cache={cache}
                archivePath={archivePath}
                password={password}
                image={current}
                fitMode={fitMode}
                viewed
                vertical={false}
              />
            ) : null}
          </div>
          <button
            type="button"
            className="viewer-nav viewer-next"
            aria-label={rightIsNext ? '다음 이미지' : '이전 이미지'}
            onClick={rightIsNext ? goNext : goPrevious}
            disabled={rightIsNext ? nextDisabled : previousDisabled}
          >
            <Icon icon={ChevronRight} />
          </button>
        </div>
      )}

      <footer className="viewer-status-bar" aria-label="뷰어 상태">
        <div className="viewer-status-line">
          <span className="viewer-folder">{folderLabel}</span>
          <span className="viewer-sep" aria-hidden="true">
            ·
          </span>
          <span className="viewer-page" aria-label="페이지 위치">
            {pageLabel}
          </span>
          <span className="viewer-sep" aria-hidden="true">
            ·
          </span>
          <span className="viewer-name">{fileName}</span>
        </div>
      </footer>
    </section>
  );
}
