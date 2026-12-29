import { describe, expect, it } from 'vitest';
import {
  rotatedBoxAspect,
  rotateClockwise,
  rotateCounterClockwise,
  rotationAfterPageTurn,
} from './viewerRotation';

describe('viewer rotation calculations', () => {
  it('cycles clockwise through 0, 90, 180, 270 and back to 0', () => {
    expect(rotateClockwise(0)).toBe(90);
    expect(rotateClockwise(90)).toBe(180);
    expect(rotateClockwise(180)).toBe(270);
    expect(rotateClockwise(270)).toBe(0);
  });

  it('cycles counter-clockwise through 0, 270, 180, 90 and back to 0', () => {
    expect(rotateCounterClockwise(0)).toBe(270);
    expect(rotateCounterClockwise(270)).toBe(180);
    expect(rotateCounterClockwise(180)).toBe(90);
    expect(rotateCounterClockwise(90)).toBe(0);
  });

  it('uses the rotated image size as the box aspect ratio', () => {
    // 400x200 가로 이미지는 90도 돌리면 200x400 세로 상자가 된다.
    expect(rotatedBoxAspect(400, 200, 0)).toBe(2);
    expect(rotatedBoxAspect(400, 200, 90)).toBe(0.5);
    expect(rotatedBoxAspect(400, 200, 180)).toBe(2);
    expect(rotatedBoxAspect(400, 200, 270)).toBe(0.5);
    expect(rotatedBoxAspect(200, 400, 90)).toBe(2);
    expect(rotatedBoxAspect(0, 200, 90)).toBe(1);
  });

  it('keeps the rotation on page turn only when the setting is on', () => {
    expect(rotationAfterPageTurn(90, true)).toBe(90);
    expect(rotationAfterPageTurn(270, true)).toBe(270);
    expect(rotationAfterPageTurn(90, false)).toBe(0);
    expect(rotationAfterPageTurn(270, false)).toBe(0);
  });
});
