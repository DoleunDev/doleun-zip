import { expect, test, type Locator, type Page } from '@playwright/test';
import { WHEEL_COOLDOWN_MS, WHEEL_THRESHOLD } from '../src/wheelPager';

const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const ARCHIVE_PATH = 'C:\\Users\\tester\\Downloads\\comic.zip';

const entries = [
  { path: 'a', isDir: true, size: 0 },
  { path: 'a/1.png', isDir: false, size: 10 },
  { path: 'a/2.png', isDir: false, size: 10 },
  { path: 'a/3.png', isDir: false, size: 10 },
  { path: 'a/4.png', isDir: false, size: 10 },
  { path: 'b', isDir: true, size: 0 },
  { path: 'b/5.png', isDir: false, size: 10 },
  { path: 'b/6.png', isDir: false, size: 10 },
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
  await page.getByRole('button', { name: 'a', exact: true }).dblclick();
  await page.getByRole('button', { name: image, exact: true }).dblclick();
  const viewer = page.getByRole('region', { name: '내부 뷰어' });
  await expect(viewer).toBeVisible();
  return viewer;
}

async function wheelOn(target: Locator, deltaY: number) {
  await target.hover();
  await target.page().mouse.wheel(0, deltaY);
}

async function waitCooldown(page: Page) {
  await page.waitForTimeout(WHEEL_COOLDOWN_MS + 50);
}

test('한 장 보기에서 휠 아래/위로 다음/이전 사진으로 한 장씩 넘기고 양끝에서 멈춘다', async ({
  page,
}) => {
  await setupFake(page);
  const viewer = await openViewer(page);
  const stage = viewer.locator('.viewer-stage');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('1 / 6');

  await viewer.getByLabel('페이지 위치').hover();
  await page.mouse.wheel(0, 100);
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('1 / 6');

  await wheelOn(stage, 100);
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('2 / 6');
  await expect(viewer.getByRole('img', { name: '2.png' })).toBeVisible();
  await waitCooldown(page);

  await wheelOn(stage, -100);
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('1 / 6');
  await waitCooldown(page);

  await wheelOn(stage, -100);
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('1 / 6');
  await waitCooldown(page);

  for (let pageNumber = 2; pageNumber <= 6; pageNumber += 1) {
    await wheelOn(stage, 100);
    await expect(viewer.getByLabel('페이지 위치')).toHaveText(`${pageNumber} / 6`);
    await waitCooldown(page);
  }
  await wheelOn(stage, 100);
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('6 / 6');
});

test('두 장 보기에서 휠 아래/위로 두 장 묶음을 넘기고 방향 설정과 무관하게 동작한다', async ({
  page,
}) => {
  await setupFake(page, {
    settings: { defaultViewMode: 'double', doublePageDirection: 'right_to_left' },
  });
  const viewer = await openViewer(page);
  const stage = viewer.locator('.viewer-stage');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('1-2 / 6');
  await expect(viewer.locator('.viewer-spread')).toHaveAttribute(
    'data-direction',
    'right_to_left',
  );

  await wheelOn(stage, 100);
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3-4 / 6');
  await expect(viewer.getByRole('img', { name: '3.png' })).toBeVisible();
  await expect(viewer.getByRole('img', { name: '4.png' })).toBeVisible();
  await waitCooldown(page);

  await wheelOn(stage, 100);
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('5-6 / 6');
  await waitCooldown(page);

  await wheelOn(stage, 100);
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('5-6 / 6');
  await waitCooldown(page);

  await wheelOn(stage, -100);
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3-4 / 6');
  await waitCooldown(page);

  await wheelOn(stage, -100);
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('1-2 / 6');
  await waitCooldown(page);

  await wheelOn(stage, -100);
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('1-2 / 6');
});

test('빠른 연속 휠과 작은 델타 누적은 한 번에 한 페이지씩만 넘긴다', async ({ page }) => {
  await setupFake(page);
  const viewer = await openViewer(page);
  const stage = viewer.locator('.viewer-stage');
  await stage.hover();

  await page.mouse.wheel(0, 100);
  await page.mouse.wheel(0, 100);
  await page.mouse.wheel(0, 100);
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('2 / 6');
  await waitCooldown(page);

  const smallStep = Math.floor(WHEEL_THRESHOLD / 4);
  await page.mouse.wheel(0, smallStep);
  await page.mouse.wheel(0, smallStep);
  await page.mouse.wheel(0, smallStep);
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('2 / 6');
  await page.mouse.wheel(0, WHEEL_THRESHOLD - smallStep * 3 + 5);
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3 / 6');
});

test('한 장·두 장 보기 스테이지의 휠은 기본 스크롤을 막는다', async ({ page }) => {
  await setupFake(page);
  const viewer = await openViewer(page);
  const stage = viewer.locator('.viewer-stage');
  const prevented = await stage.evaluate((element) => {
    const event = new WheelEvent('wheel', {
      deltaY: 10,
      bubbles: true,
      cancelable: true,
    });
    element.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(prevented).toBe(true);
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('1 / 6');
});

test('세로 스크롤 모드에서는 휠 페이지 넘김 없이 연속 스크롤을 유지한다', async ({ page }) => {
  await setupFake(page, { settings: { defaultViewMode: 'vertical' } });
  const viewer = await openViewer(page);
  await expect(viewer.locator('.viewer-stage')).toHaveAttribute('data-mode', 'vertical');
  await page.addStyleTag({ content: '.viewer-scroll-page { min-height: 600px; }' });

  const prevented = await viewer.locator('.viewer-stage').evaluate((element) => {
    const event = new WheelEvent('wheel', {
      deltaY: 100,
      bubbles: true,
      cancelable: true,
    });
    element.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(prevented).toBe(false);

  const scroll = viewer.locator('.viewer-scroll');
  await scroll.hover();
  await page.mouse.wheel(0, 120);
  await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('1 / 6');

  await page.mouse.wheel(0, 900);
  await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(600);
  await expect(viewer.getByLabel('페이지 위치')).not.toHaveText('1 / 6');
});

test('휠 넘김은 기존 방향키·읽던 위치와 함께 동작한다', async ({ page }) => {
  await setupFake(page);
  const viewer = await openViewer(page);
  const stage = viewer.locator('.viewer-stage');

  await wheelOn(stage, 100);
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('2 / 6');
  await waitCooldown(page);

  await page.keyboard.press('ArrowRight');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3 / 6');
  await page.keyboard.press('ArrowLeft');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('2 / 6');
  await waitCooldown(page);

  await wheelOn(stage, 100);
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3 / 6');
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);

  await expect(page.getByRole('button', { name: '이어서 보기 (3쪽)' })).toBeVisible();
  await page.getByRole('button', { name: '이어서 보기 (3쪽)' }).click();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3 / 6');
});

test('휠로 넘겨도 미리 읽기 창이 새 위치 주변으로 옮겨진다', async ({ page }) => {
  const tenEntries = [
    { path: 'pages', isDir: true, size: 0 },
    ...Array.from({ length: 10 }, (_, index) => ({
      path: `pages/${index + 1}.png`,
      isDir: false,
      size: 10,
    })),
  ];
  const tenImages = Object.fromEntries(
    tenEntries
      .filter((entry) => !entry.isDir)
      .map((entry) => [entry.path, PNG_DATA_URL]),
  );
  await setupFake(page, {
    archives: { [ARCHIVE_PATH]: { entries: tenEntries, images: tenImages } },
  });
  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await expect(page.getByRole('heading', { name: 'comic.zip' })).toBeVisible();
  await page.getByRole('button', { name: 'pages', exact: true }).dblclick();
  await page.getByRole('button', { name: '5.png', exact: true }).dblclick();
  const viewer = page.getByRole('region', { name: '내부 뷰어' });
  await expect(viewer).toBeVisible();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('5 / 10');

  await expect
    .poll(async () =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              __DOLEUN_FAKE_READ_REQUESTS__?: { entryPath: string }[];
            }
          ).__DOLEUN_FAKE_READ_REQUESTS__?.length ?? 0,
      ),
    )
    .toBe(7);

  await wheelOn(viewer.locator('.viewer-stage'), 100);
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('6 / 10');
  await expect
    .poll(async () =>
      page.evaluate(() =>
        (
          (
            window as unknown as {
              __DOLEUN_FAKE_READ_REQUESTS__?: { entryPath: string }[];
            }
          ).__DOLEUN_FAKE_READ_REQUESTS__ ?? []
        ).some((request) => request.entryPath === 'pages/9.png'),
      ),
    )
    .toBe(true);
});
