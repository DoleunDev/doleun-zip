export const MIN_ZOOM = 50;
export const MAX_ZOOM = 400;
export const ZOOM_STEP = 25;
export const DEFAULT_ZOOM = 100;
export const DOUBLE_CLICK_ZOOM = 200;

export interface ZoomState {
  zoom: number;
  panX: number;
  panY: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export function fitZoom(): ZoomState {
  return { zoom: DEFAULT_ZOOM, panX: 0, panY: 0 };
}

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return DEFAULT_ZOOM;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

export function stepZoom(zoom: number, direction: 1 | -1): number {
  return clampZoom(zoom + direction * ZOOM_STEP);
}

export function doubleClickZoom(zoom: number, lastZoom: number): number {
  if (zoom > DEFAULT_ZOOM) return DEFAULT_ZOOM;
  return lastZoom > DEFAULT_ZOOM ? clampZoom(lastZoom) : DOUBLE_CLICK_ZOOM;
}

function panBounds(
  content: Size,
  viewport: Size,
  zoom: number,
): { maxX: number; maxY: number } {
  const scale = zoom / 100;
  return {
    maxX: Math.abs(content.width * scale - viewport.width) / 2,
    maxY: Math.abs(content.height * scale - viewport.height) / 2,
  };
}

export function panLimits(
  content: Size,
  viewport: Size,
  zoom: number,
): { maxX: number; maxY: number } {
  if (zoom <= DEFAULT_ZOOM) return { maxX: 0, maxY: 0 };
  return panBounds(content, viewport, zoom);
}

function clampToBounds(
  panX: number,
  panY: number,
  content: Size,
  viewport: Size,
  zoom: number,
): { panX: number; panY: number } {
  const { maxX, maxY } = panBounds(content, viewport, zoom);
  const clampedX = Math.min(maxX, Math.max(-maxX, panX));
  const clampedY = Math.min(maxY, Math.max(-maxY, panY));
  return {
    panX: clampedX === 0 ? 0 : clampedX,
    panY: clampedY === 0 ? 0 : clampedY,
  };
}

/**
 * 새 페이지를 확대한 채로 넘겼을 때 가장 먼저 보여 줄 왼쪽 위(위쪽 시작) 이동값.
 * 확대한 내용이 화면보다 큰 축은 양의 값으로 왼쪽·위를 보여 주고, 작은 축은 음의 값으로 위·왼쪽에 붙인다.
 */
export function startPan(
  content: Size,
  viewport: Size,
  zoom: number,
): { panX: number; panY: number } {
  if (zoom <= DEFAULT_ZOOM) return { panX: 0, panY: 0 };
  const scale = zoom / 100;
  return {
    panX: (content.width * scale - viewport.width) / 2,
    panY: (content.height * scale - viewport.height) / 2,
  };
}

export function clampPan(
  panX: number,
  panY: number,
  content: Size,
  viewport: Size,
  zoom: number,
): { panX: number; panY: number } {
  if (zoom <= DEFAULT_ZOOM) return { panX: 0, panY: 0 };
  return clampToBounds(panX, panY, content, viewport, zoom);
}

/** 포인터 아래 지점을 유지하도록 계산한 이동값이 이미지 범위를 벗어나지 않게 다시 맞춘다. */
export function clampZoomPan(
  panX: number,
  panY: number,
  content: Size,
  viewport: Size,
  zoom: number,
): { panX: number; panY: number } {
  return clampToBounds(panX, panY, content, viewport, zoom);
}

/** 포인터가 기준점(콘텐츠 변환 중심)에서 떨어진 화면 좌표를 유지하며 확대·축소한다. */
export function zoomAt(
  view: ZoomState,
  nextZoom: number,
  pointer: Point,
  content: Size,
  viewport: Size,
): ZoomState {
  const zoom = clampZoom(nextZoom);
  const ratio = zoom / view.zoom;
  const rawPanX = pointer.x - (pointer.x - view.panX) * ratio;
  const rawPanY = pointer.y - (pointer.y - view.panY) * ratio;
  const pan = clampZoomPan(rawPanX, rawPanY, content, viewport, zoom);
  return { zoom, panX: pan.panX, panY: pan.panY };
}
