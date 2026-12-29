export type Rotation = 0 | 90 | 180 | 270;

export const ROTATION_STEP = 90;

export function rotateClockwise(rotation: Rotation): Rotation {
  return ((rotation + ROTATION_STEP) % 360) as Rotation;
}

export function rotateCounterClockwise(rotation: Rotation): Rotation {
  return ((rotation + 360 - ROTATION_STEP) % 360) as Rotation;
}

export function rotationAfterPageTurn(rotation: Rotation, keep: boolean): Rotation {
  return keep ? rotation : 0;
}

export function swapsAxes(rotation: Rotation): boolean {
  return rotation === 90 || rotation === 270;
}

/** 회전 뒤 이미지가 차지하는 상자의 가로÷세로 비율. */
export function rotatedBoxAspect(width: number, height: number, rotation: Rotation): number {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return 1;
  }
  const aspect = width / height;
  return swapsAxes(rotation) ? 1 / aspect : aspect;
}
