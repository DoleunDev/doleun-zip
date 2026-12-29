import { expect, test, type Page } from '@playwright/test';

const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const ARCHIVE_PATH = 'C:\\Users\\tester\\Downloads\\comic.zip';

const entries = [
  { path: 'pages', isDir: true, size: 0 },
  { path: 'pages/1.png', isDir: false, size: 10 },
  { path: 'pages/2.png', isDir: false, size: 10 },
  { path: 'pages/3.png', isDir: false, size: 10 },
  { path: 'pages/4.png', isDir: false, size: 10 },
];
const images = Object.fromEntries(
  entries
    .filter((entry) => !entry.isDir)
    .map((entry) => [entry.path, PNG_DATA_URL]),
);

async function setupFake(page: Page, extra: Record<string, unknown> = {}) {
  await page.addInitScript(
    (value) => {
      (window as unknown as { __DOLEUN_FAKE__?: unknown }).__DOLEUN_FAKE__ = value;
    },
    {
      pick: ARCHIVE_PATH,
      archives: { [ARCHIVE_PATH]: { entries, images } },
      ...extra,
    },
  );
  await page.goto('/');
}

async function openViewer(page: Page, image = '1.png') {
  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await expect(page.getByRole('heading', { name: 'comic.zip' })).toBeVisible();
  await page.getByRole('button', { name: 'pages', exact: true }).dblclick();
  await page.getByRole('button', { name: image, exact: true }).dblclick();
  const viewer = page.getByRole('region', { name: '내부 뷰어' });
  await expect(viewer).toBeVisible();
  return viewer;
}

async function rectOf(locator: ReturnType<Page['locator']>) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

test('한 장 보기에서 Ctrl+휠이 포인터 아래 지점을 유지하며 25%p씩 확대·축소하고 범위 끝에서 멈춘다', async ({
  page,
}) => {
  await setupFake(page);
  const viewer = await openViewer(page);
  const frame = viewer.locator('.viewer-frame');
  const image = viewer.getByRole('img', { name: '1.png' });
  await expect(frame).toHaveAttribute('data-zoom', '100');

  const frameBox = await rectOf(frame);
  const pointerX = frameBox.x + frameBox.width / 2 + 60;
  const pointerY = frameBox.y + frameBox.height / 2 + 40;
  const before = await rectOf(image);

  await page.mouse.move(pointerX, pointerY);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -100);
  await page.keyboard.up('Control');
  await expect(frame).toHaveAttribute('data-zoom', '125');

  const after = await rectOf(image);
  const relativeBeforeX = (pointerX - before.x) / before.width;
  const relativeAfterX = (pointerX - after.x) / after.width;
  const relativeBeforeY = (pointerY - before.y) / before.height;
  const relativeAfterY = (pointerY - after.y) / after.height;
  expect(Math.abs(relativeAfterX - relativeBeforeX)).toBeLessThan(0.03);
  expect(Math.abs(relativeAfterY - relativeBeforeY)).toBeLessThan(0.03);

  await page.mouse.move(pointerX, pointerY);
  await page.keyboard.down('Control');
  for (let step = 0; step < 15; step += 1) {
    await page.mouse.wheel(0, -100);
  }
  await expect(frame).toHaveAttribute('data-zoom', '400');
  for (let step = 0; step < 16; step += 1) {
    await page.mouse.wheel(0, 100);
  }
  await page.keyboard.up('Control');
  await expect(frame).toHaveAttribute('data-zoom', '50');

  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -100);
  await page.keyboard.up('Control');
  await expect(frame).toHaveAttribute('data-zoom', '75');

  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -100);
  await page.keyboard.up('Control');
  await expect(frame).toHaveAttribute('data-zoom', '100');

  await page.keyboard.press('0');
  const beforeZoomOut = await rectOf(image);
  await page.mouse.move(pointerX, pointerY);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, 100);
  await page.keyboard.up('Control');
  await expect(frame).toHaveAttribute('data-zoom', '75');
  const afterZoomOut = await rectOf(image);
  expect(
    Math.abs(
      (pointerX - afterZoomOut.x) / afterZoomOut.width -
        (pointerX - beforeZoomOut.x) / beforeZoomOut.width,
    ),
  ).toBeLessThan(0.03);
  expect(
    Math.abs(
      (pointerY - afterZoomOut.y) / afterZoomOut.height -
        (pointerY - beforeZoomOut.y) / beforeZoomOut.height,
    ),
  ).toBeLessThan(0.03);
});

test('키보드 +·-·0과 두 번 클릭이 같은 확대 규칙으로 동작하고 페이지를 넘기면 맞춤으로 돌아간다', async ({
  page,
}) => {
  await setupFake(page, { settings: { keepZoomRotationOnPageTurn: false } });
  const viewer = await openViewer(page);
  const frame = viewer.locator('.viewer-frame');
  await expect(frame).toHaveAttribute('data-zoom', '100');
  await page.waitForTimeout(200);
  const frameBox = await rectOf(frame);

  await page.mouse.dblclick(frameBox.x + frameBox.width / 2, frameBox.y + frameBox.height / 2);
  await expect(frame).toHaveAttribute('data-zoom', '200');
  await page.mouse.dblclick(frameBox.x + frameBox.width / 2, frameBox.y + frameBox.height / 2);
  await expect(frame).toHaveAttribute('data-zoom', '100');

  await page.keyboard.press('+');
  await expect(frame).toHaveAttribute('data-zoom', '125');
  await page.keyboard.press('+');
  await expect(frame).toHaveAttribute('data-zoom', '150');
  await page.keyboard.press('-');
  await expect(frame).toHaveAttribute('data-zoom', '125');
  await page.keyboard.press('0');
  await expect(frame).toHaveAttribute('data-zoom', '100');

  await page.mouse.dblclick(frameBox.x + frameBox.width / 2, frameBox.y + frameBox.height / 2);
  await expect(frame).toHaveAttribute('data-zoom', '125');
  await page.mouse.dblclick(frameBox.x + frameBox.width / 2, frameBox.y + frameBox.height / 2);
  await expect(frame).toHaveAttribute('data-zoom', '100');

  await page.keyboard.press('+');
  await page.keyboard.press('+');
  await expect(frame).toHaveAttribute('data-zoom', '150');
  await page.mouse.dblclick(frameBox.x + frameBox.width / 2, frameBox.y + frameBox.height / 2);
  await expect(frame).toHaveAttribute('data-zoom', '100');
  await page.mouse.dblclick(frameBox.x + frameBox.width / 2, frameBox.y + frameBox.height / 2);
  await expect(frame).toHaveAttribute('data-zoom', '150');

  await page.keyboard.press('ArrowRight');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('2 / 4');
  await expect(frame).toHaveAttribute('data-zoom', '100');
  await page.mouse.dblclick(frameBox.x + frameBox.width / 2, frameBox.y + frameBox.height / 2);
  await expect(frame).toHaveAttribute('data-zoom', '150');
  await page.keyboard.press('0');
  await expect(frame).toHaveAttribute('data-zoom', '100');

  await page.mouse.move(frameBox.x + frameBox.width / 2, frameBox.y + frameBox.height / 2);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -100);
  await page.keyboard.up('Control');
  await expect(frame).toHaveAttribute('data-zoom', '125');
  await page.keyboard.press('ArrowRight');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3 / 4');
  await expect(frame).toHaveAttribute('data-zoom', '100');
});

test('뷰어를 닫았다가 다시 열면 확대 상태와 직전 확대 비율이 초기화된다', async ({ page }) => {
  await setupFake(page);
  let viewer = await openViewer(page);
  await page.waitForTimeout(200);
  const frame = viewer.locator('.viewer-frame');
  const frameBox = await rectOf(frame);
  const centerX = frameBox.x + frameBox.width / 2;
  const centerY = frameBox.y + frameBox.height / 2;

  await page.mouse.dblclick(centerX, centerY);
  await expect(frame).toHaveAttribute('data-zoom', '200');
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);

  await page.getByRole('button', { name: '1.png', exact: true }).dblclick();
  viewer = page.getByRole('region', { name: '내부 뷰어' });
  await expect(viewer).toBeVisible();
  await expect(viewer.locator('.viewer-frame')).toHaveAttribute('data-zoom', '100');
  await page.waitForTimeout(200);
  const reopenedFrame = await rectOf(viewer.locator('.viewer-frame'));
  await page.mouse.dblclick(
    reopenedFrame.x + reopenedFrame.width / 2,
    reopenedFrame.y + reopenedFrame.height / 2,
  );
  await expect(viewer.locator('.viewer-frame')).toHaveAttribute('data-zoom', '200');
});

test('확대 상태에서는 끌기로 이동하고 일반 휠·Shift+휠은 페이지를 넘긴다', async ({
  page,
}) => {
  await setupFake(page, { settings: { keepZoomRotationOnPageTurn: false } });
  const viewer = await openViewer(page);
  const frame = viewer.locator('.viewer-frame');
  const image = viewer.locator('.viewer-frame .viewer-image');
  await page.waitForTimeout(200);
  const frameBox = await rectOf(frame);
  const centerX = frameBox.x + frameBox.width / 2;
  const centerY = frameBox.y + frameBox.height / 2;

  await page.mouse.dblclick(centerX, centerY);
  await expect(frame).toHaveAttribute('data-zoom', '200');

  const initial = await rectOf(image);
  await page.mouse.move(centerX, centerY);
  await page.mouse.down();
  await page.mouse.move(centerX + 120, centerY + 90, { steps: 3 });
  await page.mouse.up();
  const dragged = await rectOf(image);
  expect(dragged.x).toBeGreaterThan(initial.x + 10);
  expect(dragged.y).toBeGreaterThan(initial.y + 10);

  await page.mouse.move(centerX, centerY);
  await page.mouse.wheel(0, 100);
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('2 / 4');
  await expect(frame).toHaveAttribute('data-zoom', '100');
  await page.waitForTimeout(300);

  await page.mouse.dblclick(centerX, centerY);
  await expect(frame).toHaveAttribute('data-zoom', '200');
  await page.keyboard.down('Shift');
  await page.mouse.wheel(0, 100);
  await page.keyboard.up('Shift');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3 / 4');
  await expect(frame).toHaveAttribute('data-zoom', '100');
  await page.waitForTimeout(300);

  await page.mouse.dblclick(centerX, centerY);
  await expect(frame).toHaveAttribute('data-zoom', '200');
  await page.mouse.move(centerX, centerY);
  await page.mouse.down();
  await page.mouse.move(centerX + 5000, centerY + 5000, { steps: 5 });
  await page.mouse.up();
  const clamped = await rectOf(image);
  expect(clamped.x).toBeLessThanOrEqual(frameBox.x + 1);
  expect(clamped.y).toBeLessThanOrEqual(frameBox.y + 1);
  expect(clamped.x + clamped.width).toBeGreaterThanOrEqual(frameBox.x + frameBox.width - 1);
  expect(clamped.y + clamped.height).toBeGreaterThanOrEqual(frameBox.y + frameBox.height - 1);

  await page.mouse.move(centerX, centerY);
  await page.mouse.down();
  await page.mouse.move(centerX - 5000, centerY - 5000, { steps: 5 });
  await page.mouse.up();
  const clampedOther = await rectOf(image);
  expect(clampedOther.x).toBeLessThanOrEqual(frameBox.x + 1);
  expect(clampedOther.y).toBeLessThanOrEqual(frameBox.y + 1);
  expect(clampedOther.x + clampedOther.width).toBeGreaterThanOrEqual(
    frameBox.x + frameBox.width - 1,
  );
});

test('100% 이하에서는 일반 휠이 페이지를 넘기고 Ctrl+휠은 어느 상태에서나 확대한다', async ({
  page,
}) => {
  await setupFake(page, { settings: { keepZoomRotationOnPageTurn: false } });
  const viewer = await openViewer(page);
  const frame = viewer.locator('.viewer-frame');
  const frameBox = await rectOf(frame);
  const centerX = frameBox.x + frameBox.width / 2;
  const centerY = frameBox.y + frameBox.height / 2;
  await page.mouse.move(centerX, centerY);

  await page.keyboard.down('Control');
  await page.mouse.wheel(0, 100);
  await page.keyboard.up('Control');
  await expect(frame).toHaveAttribute('data-zoom', '75');
  await page.mouse.wheel(0, 100);
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('2 / 4');
  await expect(frame).toHaveAttribute('data-zoom', '100');
  await page.waitForTimeout(300);

  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -100);
  await page.keyboard.up('Control');
  await expect(frame).toHaveAttribute('data-zoom', '125');
  await page.keyboard.press('0');
  await expect(frame).toHaveAttribute('data-zoom', '100');

  await page.mouse.wheel(0, 100);
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3 / 4');
});

test('두 번 클릭 확대 후 페이지를 넘겨도 이미지가 선택 강조되지 않는다', async ({ page }) => {
  await setupFake(page, { settings: { keepZoomRotationOnPageTurn: false } });
  const viewer = await openViewer(page);
  const frame = viewer.locator('.viewer-frame');
  await page.waitForTimeout(200);
  const frameBox = await rectOf(frame);
  const centerX = frameBox.x + frameBox.width / 2;
  const centerY = frameBox.y + frameBox.height / 2;

  await page.mouse.dblclick(centerX, centerY);
  await expect(frame).toHaveAttribute('data-zoom', '200');
  await page.mouse.wheel(0, 100);
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('2 / 4');
  await expect(frame).toHaveAttribute('data-zoom', '100');

  const selectionState = await viewer.locator('.viewer-image').evaluate((element) => {
    const selection = window.getSelection();
    return {
      imageSelect: getComputedStyle(element).userSelect,
      frameSelect: getComputedStyle(element.closest('.viewer-frame')!).userSelect,
      selectedText: selection?.toString() ?? '',
      rangeCount: selection?.rangeCount ?? 0,
    };
  });
  expect(selectionState.imageSelect).toBe('none');
  expect(selectionState.frameSelect).toBe('none');
  expect(selectionState.selectedText).toBe('');
  expect(selectionState.rangeCount).toBe(0);
});

test('두 장 보기에서는 두 쪽 묶음 전체에 확대·이동이 한 번 적용되고 페이지를 넘기면 풀린다', async ({
  page,
}) => {
  await setupFake(page, {
    settings: {
      defaultViewMode: 'double',
      defaultFitMode: 'width',
      keepZoomRotationOnPageTurn: false,
    },
  });
  const viewer = await openViewer(page);
  const frame = viewer.locator('.viewer-frame');
  const spread = viewer.locator('.viewer-spread');
  await page.waitForTimeout(200);
  const frameBox = await rectOf(frame);
  const centerX = frameBox.x + frameBox.width / 2;
  const centerY = frameBox.y + frameBox.height / 2;

  const firstBefore = await rectOf(viewer.getByRole('img', { name: '1.png' }));
  const secondBefore = await rectOf(viewer.getByRole('img', { name: '2.png' }));
  await page.mouse.dblclick(centerX, centerY);
  await expect(frame).toHaveAttribute('data-zoom', '200');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('1-2 / 4');

  const firstZoomed = await rectOf(viewer.getByRole('img', { name: '1.png' }));
  const secondZoomed = await rectOf(viewer.getByRole('img', { name: '2.png' }));
  expect(firstZoomed.width / firstBefore.width).toBeCloseTo(2, 1);
  expect(secondZoomed.width / secondBefore.width).toBeCloseTo(2, 1);

  await page.mouse.move(centerX, centerY);
  await page.mouse.down();
  await page.mouse.move(centerX + 60, centerY + 40, { steps: 2 });
  await page.mouse.up();
  const firstDragged = await rectOf(viewer.getByRole('img', { name: '1.png' }));
  const secondDragged = await rectOf(viewer.getByRole('img', { name: '2.png' }));
  expect(firstDragged.x - firstZoomed.x).toBeCloseTo(secondDragged.x - secondZoomed.x, 0);
  expect(firstDragged.y - firstZoomed.y).toBeCloseTo(secondDragged.y - secondZoomed.y, 0);
  expect(firstDragged.x).toBeGreaterThan(firstZoomed.x);

  await page.keyboard.press('ArrowRight');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3-4 / 4');
  await expect(frame).toHaveAttribute('data-zoom', '100');
  await expect(spread).not.toHaveAttribute('style', /transform/);
});

test('세로 스크롤 보기는 확대·이동 단축키와 휠 페이지 넘김의 영향을 받지 않는다', async ({
  page,
}) => {
  await setupFake(page, { settings: { defaultViewMode: 'vertical' } });
  const viewer = await openViewer(page);
  await expect(viewer.locator('.viewer-stage')).toHaveAttribute('data-mode', 'vertical');
  await expect(viewer.locator('.viewer-frame')).toHaveCount(0);

  await page.keyboard.press('+');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('1 / 4');
  await page.keyboard.press('0');
  const scroll = viewer.locator('.viewer-scroll');
  await scroll.hover();
  await page.mouse.wheel(0, 200);
  await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
});
