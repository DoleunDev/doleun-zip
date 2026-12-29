import { describe, expect, it } from 'vitest';
import {
  DOUBLE_CLICK_ZOOM,
  clampPan,
  clampZoom,
  doubleClickZoom,
  fitZoom,
  panLimits,
  startPan,
  stepZoom,
  zoomAt,
} from './viewerZoom';

const content = { width: 800, height: 600 };
const viewport = { width: 1000, height: 800 };

describe('viewer zoom calculations', () => {
  it('clamps zoom to 50~400 and stops at both ends', () => {
    expect(clampZoom(25)).toBe(50);
    expect(clampZoom(450)).toBe(400);
    expect(clampZoom(100)).toBe(100);

    expect(stepZoom(100, 1)).toBe(125);
    expect(stepZoom(100, -1)).toBe(75);
    expect(stepZoom(50, -1)).toBe(50);
    expect(stepZoom(400, 1)).toBe(400);
    expect(stepZoom(125, 1)).toBe(150);
    expect(stepZoom(125, -1)).toBe(100);
  });

  it('returns fit at 100% with no pan', () => {
    expect(fitZoom()).toEqual({ zoom: 100, panX: 0, panY: 0 });
  });

  it('toggles double click between fit and the last zoom above 100, defaulting to 200', () => {
    expect(doubleClickZoom(100, 100)).toBe(DOUBLE_CLICK_ZOOM);
    expect(doubleClickZoom(100, 100)).toBe(200);
    expect(doubleClickZoom(125, 100)).toBe(100);
    expect(doubleClickZoom(75, 100)).toBe(200);
    expect(doubleClickZoom(100, 250)).toBe(250);
    expect(doubleClickZoom(250, 175)).toBe(100);
    expect(doubleClickZoom(125, 175)).toBe(100);
    expect(doubleClickZoom(75, 250)).toBe(250);
  });

  it('keeps the image inside the viewport when smaller and covering it when larger', () => {
    expect(panLimits(content, viewport, 100)).toEqual({ maxX: 0, maxY: 0 });
    expect(panLimits(content, viewport, 50)).toEqual({ maxX: 0, maxY: 0 });
    expect(panLimits(content, viewport, 125)).toEqual({ maxX: 0, maxY: 25 });
    expect(panLimits(content, viewport, 200)).toEqual({ maxX: 300, maxY: 200 });
    expect(panLimits(content, viewport, 400)).toEqual({ maxX: 1100, maxY: 800 });
  });

  it('starts a zoomed page at the top-left edge and centers at 100% or below', () => {
    expect(startPan(content, viewport, 200)).toEqual({ panX: 300, panY: 200 });
    // 125%에서 세로(750)는 화면(800)보다 작아 위쪽에 붙도록 음수 이동값을 쓴다.
    expect(startPan(content, viewport, 125)).toEqual({ panX: 0, panY: -25 });
    expect(startPan(content, viewport, 100)).toEqual({ panX: 0, panY: 0 });
    expect(startPan(content, viewport, 50)).toEqual({ panX: 0, panY: 0 });
  });

  it('clamps pan inside the image bounds and recenters at 100% or below', () => {
    expect(clampPan(1000, -1000, content, viewport, 200)).toEqual({
      panX: 300,
      panY: -200,
    });
    expect(clampPan(-1000, 1000, content, viewport, 200)).toEqual({
      panX: -300,
      panY: 200,
    });
    expect(clampPan(150, -120, content, viewport, 125)).toEqual({ panX: 0, panY: -25 });
    expect(clampPan(150, -120, content, viewport, 100)).toEqual({ panX: 0, panY: 0 });
    expect(clampPan(150, -120, content, viewport, 75)).toEqual({ panX: 0, panY: 0 });
  });

  it('keeps the content point under the pointer when zooming with Ctrl+wheel', () => {
    const start = { zoom: 100, panX: 0, panY: 0 };
    const point = { x: 100, y: 50 };
    const next = zoomAt(start, 200, point, content, viewport);
    // 확대 전 포인터 아래의 이미지 지점이 같은 화면 위치에 남아야 한다.
    const contentPointBefore = { x: point.x / 1, y: point.y / 1 };
    const contentPointAfter = {
      x: (point.x - next.panX) / (next.zoom / 100),
      y: (point.y - next.panY) / (next.zoom / 100),
    };
    expect(contentPointAfter.x).toBeCloseTo(contentPointBefore.x, 6);
    expect(contentPointAfter.y).toBeCloseTo(contentPointBefore.y, 6);
  });

  it('keeps the center content point when zooming around the center and clamps at edges', () => {
    const start = { zoom: 200, panX: 100, panY: -50 };
    const next = zoomAt(start, 300, { x: 0, y: 0 }, content, viewport);
    expect(next.panX).toBeCloseTo(150, 6);
    expect(next.panY).toBeCloseTo(-75, 6);

    const atEdge = zoomAt(
      { zoom: 200, panX: 1000, panY: 0 },
      100,
      { x: 0, y: 0 },
      content,
      viewport,
    );
    expect(atEdge).toEqual({ zoom: 100, panX: 100, panY: 0 });
  });

  it('keeps the anchored point when zooming out to 100% or below', () => {
    const start = { zoom: 100, panX: 0, panY: 0 };
    const point = { x: 60, y: 40 };
    const zoomedOut = zoomAt(start, 75, point, content, viewport);
    expect(zoomedOut).toEqual({ zoom: 75, panX: 15, panY: 10 });
    expect(zoomAt(zoomedOut, 100, point, content, viewport)).toEqual(start);
  });

  it('clamps pointer zoom pan when the anchored point would leave the image bounds', () => {
    const start = { zoom: 100, panX: 0, panY: 0 };
    const next = zoomAt(start, 400, { x: 9999, y: 0 }, content, viewport);
    expect(next).toEqual({ zoom: 400, panX: -1100, panY: 0 });
  });
});
