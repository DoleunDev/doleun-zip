import { expect, test, type Locator, type Page } from '@playwright/test';
import { openSettingsFromMenu } from './floating-menu';

const WIDE_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAMgAAABkCAIAAABM5OhcAAABGklEQVR4nO3SUQkAIBTAQIO9/hjLEg5BDi7APrb2DFy3nhfwJWORMBYJY5EwFgljkTAWCWORMBYJY5EwFgljkTAWCWORMBYJY5EwFgljkTAWCWORMBYJY5EwFgljkTAWCWORMBYJY5EwFgljkTAWCWORMBYJY5EwFgljkTAWCWORMBYJY5EwFgljkTAWCWORMBYJY5EwFgljkTAWCWORMBYJY5EwFgljkTAWCWORMBYJY5EwFgljkTAWCWORMBYJY5EwFgljkTAWCWORMBYJY5EwFgljkTAWCWORMBYJY5EwFgljkTAWCWORMBYJY5EwFgljkTAWCWORMBaJA8mfrbBPzaZZAAAAAElFTkSuQmCC';
const TALL_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGQAAADICAIAAACRXtOWAAABRklEQVR4nO3QUQkAIBTAwBfMYEY0lhX8G8LBAoybtY8em/zgo2DBgpUHCxasPFiwYOXBggUrDxYsWHmwYMHKgwULVh4sWLDyYMGClQcLFqw8WLBg5cGCBSsPFixYebBgwcqDBQtWHixYsPJgwYKVBwsWrDxYsGDlwYIFKw8WLFh5sGDByoMFC1YeLFiw8mDBgpUHCxasPFiwYOXBggUrDxYsWHmwYMHKgwULVh4sWLDyYMGClQcLFqw8WLBg5cGCBSsPFixYebBgwcqDBQtWHixYsPJgwYKVBwsWrDxYsGDlwYIFKw8WLFh5sGDByoMFC1YeLFiw8mDBgpUHCxasPFiwYOXBggUrDxYsWHmwYMHKgwULVh4sWLDyYMGClQcLFqw8WLBg5cGCBSsPFixYebBgwcqDBQtWHixYsPJgwYKVBwsWrDxYsGDlwYIFKw8WLFh5sGDByoMFC1YeLFiw8mDBgpUHCxasPFiwYOXBggUrDxYsWHmwYMHKgwULVh4sWLDyYMGClQcLFqw8WLBg5cGCBSsPFixYebBgwcqDBQtWHixYsPJgwYKVBwsWrLwL41v+Pt76o/gAAAAASUVORK5CYII=';

const ARCHIVE_PATH = 'C:\\Users\\tester\\Downloads\\comic.zip';
const entries = [
  { path: 'pages', isDir: true, size: 0 },
  { path: 'pages/1.png', isDir: false, size: 10 },
  { path: 'pages/2.png', isDir: false, size: 10 },
  { path: 'pages/3.png', isDir: false, size: 10 },
  { path: 'pages/4.png', isDir: false, size: 10 },
];
const wideImages = Object.fromEntries(
  entries
    .filter((entry) => !entry.isDir)
    .map((entry) => [entry.path, WIDE_PNG]),
);

async function setupFake(
  page: Page,
  extra: Record<string, unknown> = {},
  images: Record<string, string> = wideImages,
) {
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

async function rectOf(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

async function expectImageRotation(viewer: Locator, name: string, rotation: string) {
  await expect(viewer.getByRole('img', { name })).toHaveAttribute('data-rotation', rotation);
}

test('한 장 보기에서 R과 Shift+R이 90°씩 순환하고 회전 후 크기로 화면을 맞춘다', async ({
  page,
}) => {
  await setupFake(page, { settings: { defaultFitMode: 'width' } });
  const viewer = await openViewer(page);
  const frame = viewer.locator('.viewer-frame');
  const image = viewer.getByRole('img', { name: '1.png' });
  await expect(frame).toHaveAttribute('data-rotation', '0');
  await page.waitForTimeout(200);

  const initial = await rectOf(image);
  expect(initial.width / initial.height).toBeCloseTo(2, 1);

  await page.keyboard.press('r');
  await expect(frame).toHaveAttribute('data-rotation', '90');
  await expectImageRotation(viewer, '1.png', '90');
  const rotated = await rectOf(image);
  expect(rotated.width / rotated.height).toBeCloseTo(0.5, 1);
  const frameBox = await rectOf(frame);
  const frameClientWidth = await frame.evaluate((element) => element.clientWidth);
  expect(rotated.width).toBeCloseTo(frameClientWidth, 0);
  expect(rotated.y).toBeGreaterThanOrEqual(frameBox.y - 1);
  const scrollHeight = await frame.evaluate((element) => element.scrollHeight);
  expect(scrollHeight).toBeGreaterThanOrEqual(rotated.height - 1);

  await page.keyboard.press('r');
  await expect(frame).toHaveAttribute('data-rotation', '180');
  const halfTurn = await rectOf(image);
  expect(halfTurn.width / halfTurn.height).toBeCloseTo(2, 1);
  await page.keyboard.press('r');
  await expect(frame).toHaveAttribute('data-rotation', '270');
  const threeQuarterTurn = await rectOf(image);
  expect(threeQuarterTurn.width / threeQuarterTurn.height).toBeCloseTo(0.5, 1);
  await page.keyboard.press('r');
  await expect(frame).toHaveAttribute('data-rotation', '0');
  const fullTurn = await rectOf(image);
  expect(fullTurn.width / fullTurn.height).toBeCloseTo(2, 1);

  await page.keyboard.press('Shift+R');
  await expect(frame).toHaveAttribute('data-rotation', '270');
  await page.keyboard.press('Shift+R');
  await expect(frame).toHaveAttribute('data-rotation', '180');
  await page.keyboard.press('Shift+R');
  await expect(frame).toHaveAttribute('data-rotation', '90');
  await page.keyboard.press('Shift+R');
  await expect(frame).toHaveAttribute('data-rotation', '0');
});

test('높이 맞춤에서도 회전 후 세로 크기를 기준으로 맞추고 잘리는 부분 없이 스크롤된다', async ({
  page,
}) => {
  const tallImages = Object.fromEntries(
    entries
      .filter((entry) => !entry.isDir)
      .map((entry) => [entry.path, TALL_PNG]),
  );
  await setupFake(page, { settings: { defaultFitMode: 'height' } }, tallImages);
  const viewer = await openViewer(page);
  const frame = viewer.locator('.viewer-frame');
  const image = viewer.getByRole('img', { name: '1.png' });
  await page.waitForTimeout(200);
  const frameClientHeight = await frame.evaluate((element) => element.clientHeight);
  const before = await rectOf(image);
  expect(before.height).toBeCloseTo(frameClientHeight, 0);
  expect(before.width / before.height).toBeCloseTo(0.5, 1);

  await page.keyboard.press('r');
  await expect(frame).toHaveAttribute('data-rotation', '90');
  const rotated = await rectOf(image);
  expect(rotated.height).toBeCloseTo(frameClientHeight, 0);
  expect(rotated.width / rotated.height).toBeCloseTo(2, 1);
  const frameBox = await rectOf(frame);
  expect(rotated.x).toBeGreaterThanOrEqual(frameBox.x - 1);
  const scrollWidth = await frame.evaluate((element) => element.scrollWidth);
  expect(scrollWidth).toBeGreaterThanOrEqual(rotated.width - 1);
});

test('두 장 보기에서 R과 Shift+R은 두 쪽을 함께 돌린다', async ({ page }) => {
  await setupFake(page, {
    settings: {
      defaultViewMode: 'double',
      defaultFitMode: 'width',
      doublePageDirection: 'left_to_right',
    },
  });
  const viewer = await openViewer(page);
  const frame = viewer.locator('.viewer-frame');
  await expectImageRotation(viewer, '1.png', '0');
  await expectImageRotation(viewer, '2.png', '0');

  await page.keyboard.press('r');
  await expect(frame).toHaveAttribute('data-rotation', '90');
  await expectImageRotation(viewer, '1.png', '90');
  await expectImageRotation(viewer, '2.png', '90');
  const first = await rectOf(viewer.getByRole('img', { name: '1.png' }));
  const second = await rectOf(viewer.getByRole('img', { name: '2.png' }));
  expect(first.width / first.height).toBeCloseTo(0.5, 1);
  expect(second.width / second.height).toBeCloseTo(0.5, 1);
  expect(first.x).toBeLessThan(second.x);

  await page.keyboard.press('Shift+R');
  await expect(frame).toHaveAttribute('data-rotation', '0');
  await expectImageRotation(viewer, '1.png', '0');
  await expectImageRotation(viewer, '2.png', '0');
});

test('세로 스크롤에서 현재 페이지를 회전하고 보고 있던 페이지 위치를 유지한다', async ({
  page,
}) => {
  await setupFake(page, { settings: { defaultViewMode: 'vertical' } });
  const viewer = await openViewer(page, '3.png');
  const scroll = viewer.locator('.viewer-scroll');
  const pageThree = viewer.locator('[data-page-index="2"]');
  await expect
    .poll(() => scroll.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  await page.waitForTimeout(200);
  const beforeWidth = (await rectOf(pageThree)).width;
  const topBefore = await pageThree.evaluate((element) => {
    const container = element.closest('.viewer-scroll')!.getBoundingClientRect();
    return element.getBoundingClientRect().top - container.top;
  });

  await page.keyboard.press('r');
  await expectImageRotation(viewer, '3.png', '90');
  await expectImageRotation(viewer, '1.png', '0');
  const image = viewer.getByRole('img', { name: '3.png' });
  const rotated = await rectOf(image);
  expect(Math.abs(rotated.width - beforeWidth)).toBeLessThanOrEqual(2);
  expect(rotated.width / rotated.height).toBeCloseTo(0.5, 1);
  const topAfter = await pageThree.evaluate((element) => {
    const container = element.closest('.viewer-scroll')!.getBoundingClientRect();
    return element.getBoundingClientRect().top - container.top;
  });
  expect(Math.abs(topAfter - topBefore)).toBeLessThanOrEqual(2);
  const inView = await pageThree.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const container = element.closest('.viewer-scroll')!.getBoundingClientRect();
    return rect.bottom > container.top && rect.top < container.bottom;
  });
  expect(inView).toBe(true);

  await page.keyboard.press('Shift+R');
  await expectImageRotation(viewer, '3.png', '0');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3 / 4');
});

test('유지 설정이 켜져 있으면 페이지를 넘겨도 확대·회전을 유지하고 이동 위치는 처음으로 돌아간다', async ({
  page,
}) => {
  await setupFake(page, { settings: { defaultFitMode: 'width' } });
  const viewer = await openViewer(page);
  const frame = viewer.locator('.viewer-frame');
  await page.waitForTimeout(200);
  const frameBox = await rectOf(frame);
  const centerX = frameBox.x + frameBox.width / 2;
  const centerY = frameBox.y + frameBox.height / 2;
  await page.mouse.dblclick(centerX, centerY);
  await expect(frame).toHaveAttribute('data-zoom', '200');
  await page.keyboard.press('r');
  await expect(frame).toHaveAttribute('data-rotation', '90');

  await page.mouse.move(centerX, centerY);
  await page.mouse.down();
  await page.mouse.move(centerX - 150, centerY - 150, { steps: 3 });
  await page.mouse.up();

  await page.keyboard.press('ArrowRight');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('2 / 4');
  await expect(frame).toHaveAttribute('data-zoom', '200');
  await expect(frame).toHaveAttribute('data-rotation', '90');
  await expectImageRotation(viewer, '2.png', '90');

  const image = viewer.getByRole('img', { name: '2.png' });
  const frameRect = await rectOf(frame);
  await expect
    .poll(async () => {
      const rect = await rectOf(image);
      return {
        leftAligned: Math.abs(rect.x - frameRect.x) <= 2,
        topAligned: Math.abs(rect.y - frameRect.y) <= 2,
      };
    })
    .toEqual({ leftAligned: true, topAligned: true });
});

test('두 장 보기에서도 유지 설정을 켜고 넘기면 두 쪽이 모두 준비된 뒤 새 묶음을 왼쪽 위에서 시작한다', async ({
  page,
}) => {
  const mixedImages = {
    ...wideImages,
    'pages/4.png': TALL_PNG,
  };
  await setupFake(
    page,
    {
      settings: {
        defaultViewMode: 'double',
        defaultFitMode: 'width',
        doublePageDirection: 'left_to_right',
      },
    },
    mixedImages,
  );
  const viewer = await openViewer(page);
  const frame = viewer.locator('.viewer-frame');
  await page.waitForTimeout(200);
  const frameBox = await rectOf(frame);
  await page.mouse.dblclick(
    frameBox.x + frameBox.width / 2,
    frameBox.y + frameBox.height / 2,
  );
  await expect(frame).toHaveAttribute('data-zoom', '200');

  await page.keyboard.press('ArrowRight');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3-4 / 4');
  await expect(frame).toHaveAttribute('data-zoom', '200');
  await expect(viewer.getByRole('img', { name: '3.png' })).toBeVisible();
  await expect(viewer.getByRole('img', { name: '4.png' })).toBeVisible();

  const frameRect = await rectOf(frame);
  await expect
    .poll(async () => {
      const first = await rectOf(viewer.getByRole('img', { name: '3.png' }));
      const fourth = await rectOf(viewer.getByRole('img', { name: '4.png' }));
      return {
        leftAligned: Math.abs(Math.min(first.x, fourth.x) - frameRect.x) <= 3,
        topAligned: Math.abs(Math.min(first.y, fourth.y) - frameRect.y) <= 3,
      };
    })
    .toEqual({ leftAligned: true, topAligned: true });
});

test('페이지를 넘긴 직후 새 이미지를 불러오는 동안에도 확대·회전 상태를 유지한다', async ({
  page,
}) => {
  await setupFake(page, {
    settings: { defaultFitMode: 'width' },
    readDelays: { 'pages/2.png': 4000 },
  });
  const viewer = await openViewer(page);
  const frame = viewer.locator('.viewer-frame');
  await page.waitForTimeout(200);
  const frameBox = await rectOf(frame);
  await page.mouse.dblclick(
    frameBox.x + frameBox.width / 2,
    frameBox.y + frameBox.height / 2,
  );
  await expect(frame).toHaveAttribute('data-zoom', '200');
  await page.keyboard.press('r');
  await expect(frame).toHaveAttribute('data-rotation', '90');

  await page.keyboard.press('ArrowRight');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('2 / 4');
  await expect(frame).toHaveAttribute('data-zoom', '200');
  await expect(frame).toHaveAttribute('data-rotation', '90');
  await expect(viewer.getByText('불러오는 중…')).toBeVisible();

  const image = viewer.getByRole('img', { name: '2.png' });
  await expect(image).toBeVisible({ timeout: 10000 });
  const frameRect = await rectOf(frame);
  await expect
    .poll(async () => {
      const rect = await rectOf(image);
      return {
        leftAligned: Math.abs(rect.x - frameRect.x) <= 2,
        topAligned: Math.abs(rect.y - frameRect.y) <= 2,
      };
    })
    .toEqual({ leftAligned: true, topAligned: true });
});

test('유지 설정이 꺼져 있으면 페이지를 넘길 때 확대는 맞춤으로 회전은 0°로 돌아간다', async ({
  page,
}) => {
  await setupFake(page, {
    settings: { defaultFitMode: 'width', keepZoomRotationOnPageTurn: false },
  });
  const viewer = await openViewer(page);
  const frame = viewer.locator('.viewer-frame');
  await page.waitForTimeout(200);
  const frameBox = await rectOf(frame);
  await page.mouse.dblclick(
    frameBox.x + frameBox.width / 2,
    frameBox.y + frameBox.height / 2,
  );
  await expect(frame).toHaveAttribute('data-zoom', '200');
  await page.keyboard.press('r');
  await expect(frame).toHaveAttribute('data-rotation', '90');

  await page.keyboard.press('ArrowRight');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('2 / 4');
  await expect(frame).toHaveAttribute('data-zoom', '100');
  await expect(frame).toHaveAttribute('data-rotation', '0');
  await expectImageRotation(viewer, '2.png', '0');
  const rect = await rectOf(viewer.getByRole('img', { name: '2.png' }));
  expect(rect.width / rect.height).toBeCloseTo(2, 1);
});

test('설정에서 유지 체크박스를 끄면 다음에 뷰어를 열 때부터 적용된다', async ({ page }) => {
  await setupFake(page, { settings: { defaultFitMode: 'width' } });
  await openSettingsFromMenu(page);
  await page.getByRole('tab', { name: '뷰어' }).click();
  const keep = page.getByRole('checkbox', { name: '페이지를 넘길 때 확대·회전 유지' });
  await expect(keep).toBeChecked();
  await keep.uncheck();
  await page.getByRole('button', { name: '뒤로' }).click();

  const viewer = await openViewer(page);
  const frame = viewer.locator('.viewer-frame');
  await page.waitForTimeout(200);
  const frameBox = await rectOf(frame);
  await page.mouse.dblclick(
    frameBox.x + frameBox.width / 2,
    frameBox.y + frameBox.height / 2,
  );
  await expect(frame).toHaveAttribute('data-zoom', '200');
  await page.keyboard.press('r');
  await expect(frame).toHaveAttribute('data-rotation', '90');

  await page.keyboard.press('ArrowRight');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('2 / 4');
  await expect(frame).toHaveAttribute('data-zoom', '100');
  await expect(frame).toHaveAttribute('data-rotation', '0');
});

test('뷰어를 닫으면 확대·회전 상태가 초기화된다', async ({ page }) => {
  await setupFake(page, { settings: { defaultFitMode: 'width' } });
  let viewer = await openViewer(page);
  let frame = viewer.locator('.viewer-frame');
  await page.waitForTimeout(200);
  const frameBox = await rectOf(frame);
  await page.mouse.dblclick(
    frameBox.x + frameBox.width / 2,
    frameBox.y + frameBox.height / 2,
  );
  await expect(frame).toHaveAttribute('data-zoom', '200');
  await page.keyboard.press('r');
  await expect(frame).toHaveAttribute('data-rotation', '90');
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);

  await page.getByRole('button', { name: '1.png', exact: true }).dblclick();
  viewer = page.getByRole('region', { name: '내부 뷰어' });
  frame = viewer.locator('.viewer-frame');
  await expect(frame).toHaveAttribute('data-zoom', '100');
  await expect(frame).toHaveAttribute('data-rotation', '0');
  await expectImageRotation(viewer, '1.png', '0');
});
