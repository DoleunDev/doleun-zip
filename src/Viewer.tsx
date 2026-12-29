import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type SyntheticEvent,
} from 'react';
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
import { parsePageInput } from './viewerNavigation';
import {
  DEFAULT_ZOOM,
  DOUBLE_CLICK_ZOOM,
  clampPan,
  clampZoom,
  clampZoomPan,
  doubleClickZoom,
  fitZoom,
  startPan,
  stepZoom,
  zoomAt,
  type Size,
  type ZoomState,
} from './viewerZoom';
import {
  rotatedBoxAspect,
  rotateClockwise,
  rotateCounterClockwise,
  rotationAfterPageTurn,
  type Rotation,
} from './viewerRotation';
import {
  ViewerImageCache,
  prefetchIndices,
  viewerCacheKey,
} from './viewerCache';
import {
  WHEEL_THRESHOLD,
  createWheelPager,
  normalizeWheelDelta,
} from './wheelPager';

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
  keepZoomRotationOnPageTurn: boolean;
  menuOpen?: boolean;
  shortcutsOpen?: boolean;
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
  rotation: Rotation;
  imageStyle?: CSSProperties;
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
  rotation,
  imageStyle,
  onMediaReady,
}: ViewerPageProps) {
  const mediaReadyRef = useRef(onMediaReady);
  mediaReadyRef.current = onMediaReady;
  const [state, setState] = useState<ViewerPageState>({ status: 'idle' });
  const [imageLoaded, setImageLoaded] = useState(false);
  const [naturalSize, setNaturalSize] = useState<Size | null>(null);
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

  // 세로 보기가 아닐 때는 회전·맞춤 상자가 실제 이미지 비율을 갖춘 뒤 다시 재어야 한다.
  useLayoutEffect(() => {
    if (vertical || naturalSize === null) return;
    mediaReadyRef.current?.();
  }, [naturalSize, vertical]);

  function handleImageLoad(event: SyntheticEvent<HTMLImageElement>) {
    const target = event.currentTarget;
    if (target.naturalWidth > 0 && target.naturalHeight > 0) {
      setNaturalSize({ width: target.naturalWidth, height: target.naturalHeight });
    } else if (!vertical) {
      mediaReadyRef.current?.();
    }
    if (vertical) setImageLoaded(true);
  }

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

  const boxAspect = naturalSize
    ? rotatedBoxAspect(naturalSize.width, naturalSize.height, rotation)
    : 1;
  const boxStyle = {
    '--box-aspect': boxAspect,
    '--rotation': `${rotation}deg`,
    ...imageStyle,
  } as CSSProperties;

  const imageElement =
    state.status === 'ready' ? (
      <div
        className="viewer-image-box"
        data-fit={fitMode}
        data-rotation={rotation}
        data-aspect-ready={naturalSize ? 'true' : 'false'}
        style={boxStyle}
      >
        <img
          className="viewer-image"
          data-fit={fitMode}
          data-rotation={rotation}
          src={state.url}
          alt={image.name}
          draggable={false}
          onLoad={handleImageLoad}
          onError={handleDisplayError}
        />
      </div>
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

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

function isPlainShortcut(event: KeyboardEvent, letter: string): boolean {
  return (
    (event.key.toLowerCase() === letter || event.code === `Key${letter.toUpperCase()}`) &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey
  );
}

function hasOpenDialog(): boolean {
  return (
    document.querySelector(
      '[role="dialog"], [role="alertdialog"], [aria-modal="true"], .dialog-backdrop',
    ) !== null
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
  keepZoomRotationOnPageTurn,
  menuOpen = false,
  shortcutsOpen = false,
  onClose,
  onPositionChange,
  topContent,
}: ViewerProps) {
  const [index, setIndex] = useState(() => clampIndex(startIndex, images.length));
  const mode: ViewMode = initialMode;
  const fitMode: FitMode = initialFitMode;
  const [fullscreen, setFullscreen] = useState(initialFullscreen);
  const [zoomState, setZoomState] = useState<ZoomState>(fitZoom);
  const zoomStateRef = useRef(zoomState);
  zoomStateRef.current = zoomState;
  const [rotation, setRotation] = useState<Rotation>(0);
  const [verticalRotations, setVerticalRotations] = useState<Record<number, Rotation>>({});
  const pendingStartPanRef = useRef(false);
  const lastZoomRef = useRef(DOUBLE_CLICK_ZOOM);
  const zoomWheelAccumulatorRef = useRef(0);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    panX: number;
    panY: number;
    zoom: number;
    offsetX: number;
    offsetY: number;
    content: Size;
    viewport: Size;
  } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [goOpen, setGoOpen] = useState(false);
  const [goValue, setGoValue] = useState('');
  const [goError, setGoError] = useState<string | null>(null);
  const goInputRef = useRef<HTMLInputElement | null>(null);
  const goFormRef = useRef<HTMLFormElement | null>(null);
  const containerRef = useRef<HTMLElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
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
  const verticalRotationRestoreRef = useRef<{ index: number; top: number } | null>(null);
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

  function measureZoomGeometry(): {
    content: Size;
    viewport: Size;
    centerX: number;
    centerY: number;
    offsetX: number;
    offsetY: number;
  } | null {
    const frame = frameRef.current;
    if (!frame) return null;
    const frameRect = frame.getBoundingClientRect();
    const viewport = { width: frameRect.width, height: frameRect.height };
    const centerX = frameRect.left + frameRect.width / 2;
    const centerY = frameRect.top + frameRect.height / 2;
    const state = zoomStateRef.current;
    const scale = state.zoom / 100;
    const renderedImages = Array.from(
      frame.querySelectorAll<HTMLImageElement>('.viewer-image'),
    );
    let minLeft = Number.POSITIVE_INFINITY;
    let maxRight = Number.NEGATIVE_INFINITY;
    let minTop = Number.POSITIVE_INFINITY;
    let maxBottom = Number.NEGATIVE_INFINITY;
    for (const image of renderedImages) {
      const rect = image.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      minLeft = Math.min(minLeft, rect.left);
      maxRight = Math.max(maxRight, rect.right);
      minTop = Math.min(minTop, rect.top);
      maxBottom = Math.max(maxBottom, rect.bottom);
    }
    if (!Number.isFinite(minLeft) || !Number.isFinite(minTop)) {
      return { content: viewport, viewport, centerX, centerY, offsetX: 0, offsetY: 0 };
    }
    // 스크롤·안전 정렬로 내용 상자가 화면 가운데에서 밀려 있을 수 있어 그 차이를 따로 기억한다.
    const offsetX = (minLeft + maxRight) / 2 - centerX - state.panX;
    const offsetY = (minTop + maxBottom) / 2 - centerY - state.panY;
    return {
      content: {
        width: (maxRight - minLeft) / scale,
        height: (maxBottom - minTop) / scale,
      },
      viewport,
      centerX,
      centerY,
      offsetX,
      offsetY,
    };
  }

  /** 내용 상자가 화면 가운데에서 밀린 값을 확대 비율이 바뀐 뒤에도 맞게 환산한다. */
  function zeroPanOffsetForZoom(offset: number, fromZoom: number, toZoom: number): number {
    // 두 장 보기는 묶음 중심을 기준으로 확대하므로 밀림 보정값도 확대 비율을 따른다.
    if (mode !== 'double' || fromZoom <= 0) return offset;
    return offset * (toZoom / fromZoom);
  }

  /** 가운데 기준 이동값을 실제 이미지 상자에 적용할 이동값으로 바꾼다. */
  function layoutPan(
    centered: { panX: number; panY: number },
    offsetX: number,
    offsetY: number,
    fromZoom: number,
    toZoom: number,
  ): { panX: number; panY: number } {
    return {
      panX: centered.panX - zeroPanOffsetForZoom(offsetX, fromZoom, toZoom),
      panY: centered.panY - zeroPanOffsetForZoom(offsetY, fromZoom, toZoom),
    };
  }

  function applyZoomState(next: ZoomState) {
    zoomStateRef.current = next;
    zoomWheelAccumulatorRef.current = 0;
    if (next.zoom > DEFAULT_ZOOM) lastZoomRef.current = next.zoom;
    setZoomState(next);
  }

  function applyZoom(
    nextZoom: number,
    pointer?: { clientX: number; clientY: number },
  ) {
    pendingStartPanRef.current = false;
    const currentState = zoomStateRef.current;
    const geometry = measureZoomGeometry();
    if (!geometry) {
      const zoom = clampZoom(nextZoom);
      applyZoomState({
        zoom,
        panX: zoom <= DEFAULT_ZOOM ? 0 : currentState.panX,
        panY: zoom <= DEFAULT_ZOOM ? 0 : currentState.panY,
      });
      return;
    }
    const point = pointer
      ? {
          x: pointer.clientX - geometry.centerX,
          y: pointer.clientY - geometry.centerY,
        }
      : { x: 0, y: 0 };
    const centeredStart: ZoomState = {
      zoom: currentState.zoom,
      panX: currentState.panX + geometry.offsetX,
      panY: currentState.panY + geometry.offsetY,
    };
    const next = zoomAt(centeredStart, nextZoom, point, geometry.content, geometry.viewport);
    const pan = layoutPan(
      next,
      geometry.offsetX,
      geometry.offsetY,
      currentState.zoom,
      next.zoom,
    );
    applyZoomState({ zoom: next.zoom, panX: pan.panX, panY: pan.panY });
  }

  function handlePageMediaReady() {
    if (pendingStartPanRef.current) {
      const expected = mode === 'double' ? spreadImages.length : 1;
      const ready =
        frameRef.current === null
          ? 0
          : Array.from(
              frameRef.current.querySelectorAll<HTMLElement>('.viewer-image-box'),
            ).filter((box) => box.dataset.aspectReady === 'true').length;
      if (ready >= expected) {
        const geometry = measureZoomGeometry();
        if (geometry) {
          pendingStartPanRef.current = false;
          const zoom = zoomStateRef.current.zoom;
          const pan = layoutPan(
            startPan(geometry.content, geometry.viewport, zoom),
            geometry.offsetX,
            geometry.offsetY,
            zoom,
            zoom,
          );
          applyZoomState({ zoom, panX: pan.panX, panY: pan.panY });
        }
      }
    }
    revalidateZoomBounds();
  }

  function revalidateZoomBounds() {
    const currentState = zoomStateRef.current;
    if (
      currentState.zoom === DEFAULT_ZOOM &&
      currentState.panX === 0 &&
      currentState.panY === 0
    ) {
      return;
    }
    const geometry = measureZoomGeometry();
    if (!geometry) return;
    const pan = clampZoomPan(
      currentState.panX + geometry.offsetX,
      currentState.panY + geometry.offsetY,
      geometry.content,
      geometry.viewport,
      currentState.zoom,
    );
    const layout = layoutPan(
      pan,
      geometry.offsetX,
      geometry.offsetY,
      currentState.zoom,
      currentState.zoom,
    );
    if (layout.panX === currentState.panX && layout.panY === currentState.panY) return;
    applyZoomState({
      zoom: currentState.zoom,
      panX: layout.panX,
      panY: layout.panY,
    });
  }

  function handleFramePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (mode === 'vertical' || event.button !== 0) return;
    pendingStartPanRef.current = false;
    const currentState = zoomStateRef.current;
    if (currentState.zoom <= DEFAULT_ZOOM) return;
    const geometry = measureZoomGeometry();
    if (!geometry) return;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      panX: currentState.panX,
      panY: currentState.panY,
      zoom: currentState.zoom,
      offsetX: geometry.offsetX,
      offsetY: geometry.offsetY,
      content: geometry.content,
      viewport: geometry.viewport,
    };
    if (typeof event.currentTarget.setPointerCapture === 'function') {
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    setDragging(true);
  }

  function handleFramePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const pan = clampPan(
      drag.panX + (event.clientX - drag.startX) + drag.offsetX,
      drag.panY + (event.clientY - drag.startY) + drag.offsetY,
      drag.content,
      drag.viewport,
      drag.zoom,
    );
    const layout = layoutPan(pan, drag.offsetX, drag.offsetY, drag.zoom, drag.zoom);
    applyZoomState({ zoom: drag.zoom, panX: layout.panX, panY: layout.panY });
  }

  function endFrameDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    if (
      typeof event.currentTarget.hasPointerCapture === 'function' &&
      typeof event.currentTarget.releasePointerCapture === 'function' &&
      event.currentTarget.hasPointerCapture(event.pointerId)
    ) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function handleFrameDoubleClick(event: ReactMouseEvent<HTMLDivElement>) {
    if (mode === 'vertical') return;
    if ((event.target as HTMLElement).closest('button')) return;
    window.getSelection()?.removeAllRanges();
    const currentState = zoomStateRef.current;
    applyZoom(doubleClickZoom(currentState.zoom, lastZoomRef.current));
  }

  function openGo() {
    const start =
      images.length === 0 ? 1 : mode === 'double' ? spreadStart + 1 : index + 1;
    setGoValue(String(start));
    setGoError(null);
    setGoOpen(true);
  }

  function closeGo() {
    setGoOpen(false);
    setGoError(null);
  }

  function submitGo() {
    const result = parsePageInput(goValue, images.length);
    if (!result.ok) {
      setGoError(result.message);
      return;
    }
    closeGo();
    jumpTo(result.index);
  }

  function rotatePage(direction: 1 | -1) {
    if (mode === 'vertical') {
      verticalRotationRestoreRef.current = captureVerticalAnchor(index);
      setVerticalRotations((current) => {
        const angle = current[index] ?? 0;
        return {
          ...current,
          [index]: direction === 1 ? rotateClockwise(angle) : rotateCounterClockwise(angle),
        };
      });
      return;
    }
    pendingStartPanRef.current = false;
    setRotation((current) =>
      direction === 1 ? rotateClockwise(current) : rotateCounterClockwise(current),
    );
  }

  const previousIndexRef = useRef(index);
  useLayoutEffect(() => {
    if (previousIndexRef.current === index) return;
    previousIndexRef.current = index;
    dragRef.current = null;
    setDragging(false);
    window.getSelection()?.removeAllRanges();
    if (mode === 'vertical') {
      pendingStartPanRef.current = false;
      applyZoomState(fitZoom());
      return;
    }
    if (keepZoomRotationOnPageTurn) {
      const zoom = zoomStateRef.current.zoom;
      pendingStartPanRef.current = zoom > DEFAULT_ZOOM;
      applyZoomState({ zoom, panX: 0, panY: 0 });
    } else {
      pendingStartPanRef.current = false;
      applyZoomState(fitZoom());
      setRotation((current) => rotationAfterPageTurn(current, false));
    }
  }, [index, keepZoomRotationOnPageTurn, mode]);

  useLayoutEffect(() => {
    if (mode === 'vertical') return;
    revalidateZoomBounds();
  }, [mode, rotation]);

  useEffect(() => {
    if (!goOpen) return;
    const input = goInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [goOpen]);

  useEffect(() => {
    if (!goOpen) return undefined;
    function handlePointerDown(event: PointerEvent) {
      const form = goFormRef.current;
      if (form && event.target instanceof Node && form.contains(event.target)) return;
      setGoOpen(false);
      setGoError(null);
    }
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => document.removeEventListener('pointerdown', handlePointerDown, true);
  }, [goOpen]);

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

  function restoreVerticalPage(
    restore: { index: number; top: number } | null,
    reanchor: boolean,
  ) {
    if (restore === null) return;
    const container = scrollRef.current;
    if (!container) return;
    const offset = pageOffset(container, restore.index);
    if (offset === null) return;
    adjustVerticalScroll(offset - restore.top);
    if (!reanchor) return;
    const nextOffset = pageOffset(container, restore.index);
    if (nextOffset !== null) {
      verticalAnchorRef.current = { index: restore.index, top: nextOffset };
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
      if (event.ctrlKey) {
        const delta =
          event.deltaY !== 0
            ? normalizeWheelDelta(event.deltaY, event.deltaMode)
            : normalizeWheelDelta(event.deltaX, event.deltaMode);
        if (!Number.isFinite(delta) || delta === 0) return;
        event.preventDefault();
        if (
          zoomWheelAccumulatorRef.current !== 0 &&
          Math.sign(zoomWheelAccumulatorRef.current) !== Math.sign(delta)
        ) {
          zoomWheelAccumulatorRef.current = 0;
        }
        zoomWheelAccumulatorRef.current += delta;
        if (Math.abs(zoomWheelAccumulatorRef.current) < WHEEL_THRESHOLD) return;
        const direction = zoomWheelAccumulatorRef.current < 0 ? 1 : -1;
        zoomWheelAccumulatorRef.current = 0;
        applyZoom(stepZoom(zoomStateRef.current.zoom, direction), {
          clientX: event.clientX,
          clientY: event.clientY,
        });
        return;
      }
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
      if (shortcutsOpen) return;
      if (event.key === 'Escape') {
        if (event.defaultPrevented) return;
        if (goOpen) {
          event.preventDefault();
          closeGo();
          return;
        }
        event.preventDefault();
        void closeViewer();
        return;
      }
      if (event.key === 'F11') {
        event.preventDefault();
        void toggleFullscreen();
        return;
      }
      if (isEditableTarget(event.target)) return;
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
      const overlayOpen = menuOpen || hasOpenDialog();
      if (isPlainShortcut(event, 'g') && !overlayOpen) {
        event.preventDefault();
        if (event.repeat) return;
        openGo();
        return;
      }
      if (isPlainShortcut(event, 'r') && !overlayOpen) {
        event.preventDefault();
        if (event.repeat) return;
        rotatePage(event.shiftKey ? -1 : 1);
        return;
      }
      if (mode !== 'vertical' && !overlayOpen && !event.ctrlKey && !event.altKey && !event.metaKey) {
        if (event.key === '+' || event.key === '=') {
          event.preventDefault();
          applyZoom(stepZoom(zoomStateRef.current.zoom, 1));
          return;
        }
        if (event.key === '-' || event.key === '_') {
          event.preventDefault();
          applyZoom(stepZoom(zoomStateRef.current.zoom, -1));
          return;
        }
        if (event.key === '0') {
          event.preventDefault();
          applyZoomState(fitZoom());
          return;
        }
      }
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
    verticalRestoreRef.current = null;
    restoreVerticalPage(restore, false);
  }, [mode, index]);

  useLayoutEffect(() => {
    if (mode !== 'vertical') return;
    const restore = verticalRotationRestoreRef.current;
    verticalRotationRestoreRef.current = null;
    restoreVerticalPage(restore, true);
  }, [mode, verticalRotations]);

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
  const zoomStyle: CSSProperties | undefined =
    zoomState.zoom === DEFAULT_ZOOM && zoomState.panX === 0 && zoomState.panY === 0
      ? undefined
      : {
          transform: `translate(${zoomState.panX}px, ${zoomState.panY}px) scale(${
            zoomState.zoom / 100
          })`,
        };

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
                    rotation={verticalRotations[pageIndex] ?? 0}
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
          <div
            ref={frameRef}
            className="viewer-frame"
            data-zoom={zoomState.zoom}
            data-zoomed={zoomState.zoom > DEFAULT_ZOOM ? 'true' : 'false'}
            data-rotation={rotation}
            data-dragging={dragging ? 'true' : 'false'}
            onPointerDown={handleFramePointerDown}
            onPointerMove={handleFramePointerMove}
            onPointerUp={endFrameDrag}
            onPointerCancel={endFrameDrag}
            onLostPointerCapture={endFrameDrag}
            onDoubleClick={handleFrameDoubleClick}
            onDragStart={(event) => event.preventDefault()}
          >
            {mode === 'double' ? (
              <div
                className="viewer-spread"
                data-direction={doublePageDirection}
                style={zoomStyle}
              >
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
                      rotation={rotation}
                      onMediaReady={handlePageMediaReady}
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
                rotation={rotation}
                imageStyle={zoomStyle}
                onMediaReady={handlePageMediaReady}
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

      {goOpen ? (
        <form
          ref={goFormRef}
          className="viewer-go"
          role="dialog"
          aria-label="쪽 번호로 이동"
          onSubmit={(event) => {
            event.preventDefault();
            submitGo();
          }}
        >
          <input
            ref={goInputRef}
            className="viewer-go-input"
            type="text"
            inputMode="numeric"
            aria-label="쪽 번호"
            value={goValue}
            aria-invalid={goError ? 'true' : undefined}
            onChange={(event) => {
              setGoValue(event.target.value);
              if (goError) setGoError(null);
            }}
          />
          {goError ? (
            <p className="viewer-go-error" role="alert">
              {goError}
            </p>
          ) : null}
        </form>
      ) : null}

      <footer className="viewer-status-bar" aria-label="뷰어 상태">
        <div className="viewer-status-line">
          <span className="viewer-folder">{folderLabel}</span>
          <span className="viewer-sep" aria-hidden="true">
            ·
          </span>
          <button
            type="button"
            className="viewer-page viewer-page-button"
            aria-label="페이지 위치"
            aria-haspopup="dialog"
            aria-expanded={goOpen}
            onClick={openGo}
          >
            {pageLabel}
          </button>
          <span className="viewer-sep" aria-hidden="true">
            ·
          </span>
          <span className="viewer-name">{fileName}</span>
        </div>
      </footer>
    </section>
  );
}
