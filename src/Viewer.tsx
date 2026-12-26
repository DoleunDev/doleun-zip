import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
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

interface ViewerPageProps {
  gateway: Gateway;
  archivePath: string;
  password: string | null;
  image: ViewerImage;
  fitMode: FitMode;
  cacheRef: RefObject<Map<string, Promise<Uint8Array>>>;
  onMediaReady?: () => void;
}

function ViewerPage({
  gateway,
  archivePath,
  password,
  image,
  fitMode,
  cacheRef,
  onMediaReady,
}: ViewerPageProps) {
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const mediaReadyRef = useRef(onMediaReady);
  mediaReadyRef.current = onMediaReady;

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    setLoading(true);
    setLoadError(null);
    setImageUrl(null);
    const requestKey = `${archivePath}\u0000${image.path}\u0000${password ?? ''}`;
    const cache = cacheRef.current;
    let request = cache.get(requestKey);
    if (!request) {
      request = gateway.readArchiveEntry(archivePath, image.path, password ?? undefined);
      cache.set(requestKey, request);
    }
    request
      .then((bytes) => {
        if (cancelled) return;
        const data = new Uint8Array(bytes.byteLength);
        data.set(bytes);
        const blob = new Blob([data], { type: imageMimeType(image.name) });
        objectUrl = URL.createObjectURL(blob);
        setImageUrl(objectUrl);
        setLoading(false);
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        if (cache.get(requestKey) === request) {
          cache.delete(requestKey);
        }
        setLoadError(caught instanceof Error ? caught.message : '이미지를 읽지 못했습니다.');
        setLoading(false);
      });
    return () => {
      cancelled = true;
      if (objectUrl !== null) URL.revokeObjectURL(objectUrl);
    };
  }, [archivePath, cacheRef, gateway, image.name, image.path, password]);

  useEffect(() => {
    if (!loading && (loadError !== null || imageUrl === null)) {
      mediaReadyRef.current?.();
    }
  }, [imageUrl, loadError, loading]);

  return (
    <>
      {loading && <p className="viewer-status">불러오는 중…</p>}
      {!loading && loadError !== null && (
        <p className="viewer-status viewer-error" role="alert">
          {loadError}
        </p>
      )}
      {!loading && loadError === null && imageUrl !== null && (
        <img
          className="viewer-image"
          data-fit={fitMode}
          src={imageUrl}
          alt={image.name}
          onLoad={() => mediaReadyRef.current?.()}
          onError={() => {
            setLoadError('이미지를 표시하지 못했습니다.');
            mediaReadyRef.current?.();
          }}
        />
      )}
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
  onClose,
  onPositionChange,
  topContent,
}: ViewerProps) {
  const [index, setIndex] = useState(() => clampIndex(startIndex, images.length));
  const mode: ViewMode = initialMode;
  const fitMode: FitMode = initialFitMode;
  const [fullscreen, setFullscreen] = useState(initialFullscreen);
  const containerRef = useRef<HTMLElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const cacheRef = useRef<Map<string, Promise<Uint8Array>>>(new Map());
  const positionCallbackRef = useRef(onPositionChange);
  positionCallbackRef.current = onPositionChange;
  const verticalTargetRef = useRef<number | null>(null);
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

  function scrollVerticalTo(pageIndex: number) {
    const container = scrollRef.current;
    if (!container) return;
    const target = container.querySelector<HTMLElement>(`[data-page-index="${pageIndex}"]`);
    if (!target) return;
    const delta = target.getBoundingClientRect().top - container.getBoundingClientRect().top;
    container.scrollTop += delta;
    programmaticScrollTopRef.current = container.scrollTop;
  }

  useEffect(() => {
    if (mode !== 'vertical') {
      verticalTargetRef.current = null;
      loadedPagesRef.current = new Set();
      programmaticScrollTopRef.current = null;
      return;
    }
    verticalTargetRef.current = index;
    loadedPagesRef.current = new Set();
    programmaticScrollTopRef.current = null;
    scrollVerticalTo(index);
    if (images.length === 0) {
      verticalTargetRef.current = null;
    }
  }, [mode]);

  function handleVerticalPageReady(pageIndex: number) {
    if (mode !== 'vertical') return;
    loadedPagesRef.current.add(pageIndex);
    const target = verticalTargetRef.current;
    if (target === null) return;
    scrollVerticalTo(target);
    if (loadedPagesRef.current.size >= images.length) {
      verticalTargetRef.current = null;
    }
  }

  function clearVerticalTarget() {
    if (verticalTargetRef.current !== null) {
      verticalTargetRef.current = null;
      loadedPagesRef.current = new Set();
    }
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
      setIndex(bestIndex);
    }
  }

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
                <ViewerPage
                  gateway={gateway}
                  archivePath={archivePath}
                  password={password}
                  image={image}
                  fitMode={fitMode}
                  cacheRef={cacheRef}
                  onMediaReady={() => handleVerticalPageReady(pageIndex)}
                />
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="viewer-stage" data-mode={mode}>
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
                      gateway={gateway}
                      archivePath={archivePath}
                      password={password}
                      image={image}
                      fitMode={fitMode}
                      cacheRef={cacheRef}
                    />
                  </div>
                ))}
              </div>
            ) : current ? (
              <ViewerPage
                gateway={gateway}
                archivePath={archivePath}
                password={password}
                image={current}
                fitMode={fitMode}
                cacheRef={cacheRef}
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
