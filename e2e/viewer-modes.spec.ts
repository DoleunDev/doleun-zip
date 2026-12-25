import { expect, test, type Page } from '@playwright/test';
import { openSettingsFromMenu } from './floating-menu';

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
const images = {
  'pages/1.png': PNG_DATA_URL,
  'pages/2.png': PNG_DATA_URL,
  'pages/3.png': PNG_DATA_URL,
  'pages/4.png': PNG_DATA_URL,
};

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

async function openViewer(page: Page) {
  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await expect(page.getByRole('heading', { name: 'comic.zip' })).toBeVisible();
  await page.getByRole('button', { name: 'pages' }).dblclick();
  await page.getByRole('button', { name: '1.png' }).dblclick();
  const viewer = page.getByRole('region', { name: '내부 뷰어' });
  await expect(viewer).toBeVisible();
  return viewer;
}

test('한 장·두 장·세로 스크롤 보기를 전환하고 페이지 표시와 읽던 위치가 일치한다', async ({
  page,
}) => {
  await setupFake(page);
  const viewer = await openViewer(page);

  await expect(viewer.getByLabel('페이지 위치')).toHaveText('1 / 4');
  await expect(viewer.getByRole('button', { name: '한 장 보기' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  await viewer.getByRole('button', { name: '두 장 보기' }).click();
  await expect(viewer.getByRole('button', { name: '두 장 보기' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('1-2 / 4');
  await expect(viewer.getByRole('img', { name: '1.png' })).toBeVisible();
  await expect(viewer.getByRole('img', { name: '2.png' })).toBeVisible();

  const firstBox = await viewer.getByRole('img', { name: '1.png' }).boundingBox();
  const secondBox = await viewer.getByRole('img', { name: '2.png' }).boundingBox();
  expect(firstBox).not.toBeNull();
  expect(secondBox).not.toBeNull();
  expect(firstBox!.x).toBeLessThan(secondBox!.x);

  await viewer.getByRole('button', { name: '다음 이미지' }).click();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3-4 / 4');
  await viewer.getByRole('button', { name: '이전 이미지' }).click();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('1-2 / 4');

  await viewer.getByRole('button', { name: '세로 스크롤' }).click();
  await expect(viewer.getByRole('button', { name: '세로 스크롤' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('1 / 4');

  await viewer.getByRole('img', { name: '3.png' }).evaluate((element) => {
    element.scrollIntoView({ block: 'start' });
  });
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3 / 4');

  await viewer.getByRole('button', { name: '한 장 보기' }).click();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3 / 4');
  await expect(viewer.getByRole('img', { name: '3.png' })).toBeVisible();

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  await viewer.getByRole('button', { name: '목록으로' }).click();
  await expect(page.getByRole('button', { name: '이어서 보기 (3쪽)' })).toBeVisible();
});

test('두 장 보기 방향을 오른쪽→왼쪽으로 바꾸면 배치와 넘김 방향이 바뀌고 설정이 유지된다', async ({
  page,
}) => {
  await setupFake(page);

  await openSettingsFromMenu(page);
  await page.getByRole('tab', { name: '뷰어' }).click();
  await page.getByRole('radio', { name: '오른쪽 → 왼쪽 (일본 만화)' }).click();
  await expect(page.getByRole('radio', { name: '오른쪽 → 왼쪽 (일본 만화)' })).toBeChecked();

  await page.reload();
  await openSettingsFromMenu(page);
  await page.getByRole('tab', { name: '뷰어' }).click();
  await expect(page.getByRole('radio', { name: '오른쪽 → 왼쪽 (일본 만화)' })).toBeChecked();
  await page.getByRole('button', { name: '뒤로' }).click();

  const viewer = await openViewer(page);
  await viewer.getByRole('button', { name: '두 장 보기' }).click();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('1-2 / 4');

  const firstBox = await viewer.getByRole('img', { name: '1.png' }).boundingBox();
  const secondBox = await viewer.getByRole('img', { name: '2.png' }).boundingBox();
  expect(firstBox).not.toBeNull();
  expect(secondBox).not.toBeNull();
  expect(firstBox!.x).toBeGreaterThan(secondBox!.x);

  await page.keyboard.press('ArrowLeft');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3-4 / 4');
  await expect(viewer.getByRole('img', { name: '3.png' })).toBeVisible();
  await expect(viewer.getByRole('img', { name: '4.png' })).toBeVisible();

  await page.keyboard.press('ArrowRight');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('1-2 / 4');

  await viewer.getByRole('button', { name: '다음 이미지' }).click();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3-4 / 4');
  await viewer.getByRole('button', { name: '이전 이미지' }).click();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('1-2 / 4');
});

test('세로 스크롤로 바꾸는 중 이미지가 로딩되는 동안 스크롤 위치가 흔들려도 현재 페이지를 지킨다', async ({
  page,
}) => {
  await setupFake(page, {
    readDelays: {
      'pages/1.png': 500,
      'pages/2.png': 500,
      'pages/4.png': 500,
    },
  });
  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await page.getByRole('button', { name: 'pages' }).dblclick();
  await page.getByRole('button', { name: '3.png' }).dblclick();
  const viewer = page.getByRole('region', { name: '내부 뷰어' });
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3 / 4');

  await viewer.getByRole('button', { name: '세로 스크롤' }).click();
  await page.waitForTimeout(50);
  await page.evaluate(() => {
    const scroll = document.querySelector<HTMLElement>('.viewer-scroll')!;
    const firstPage = scroll.querySelector<HTMLElement>('[data-page-index="0"]')!;
    firstPage.style.minHeight = '800px';
    scroll.scrollTop = 100;
    scroll.dispatchEvent(new Event('scroll', { bubbles: true }));
  });
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3 / 4');

  await page.waitForTimeout(700);
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3 / 4');
  await expect
    .poll(() =>
      viewer.getByRole('img', { name: '3.png' }).evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const container = element.closest('.viewer-scroll')!.getBoundingClientRect();
        return rect.top >= container.top - 2 && rect.top < container.bottom;
      }),
    )
    .toBe(true);
});

test('이미지가 늦게 도착해도 세로 스크롤 위치가 1쪽으로 돌아가지 않는다', async ({ page }) => {
  await setupFake(page, {
    readDelays: {
      'pages/1.png': 150,
      'pages/2.png': 250,
      'pages/4.png': 50,
    },
  });
  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await page.getByRole('button', { name: 'pages' }).dblclick();
  await page.getByRole('button', { name: '3.png' }).dblclick();
  const viewer = page.getByRole('region', { name: '내부 뷰어' });
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3 / 4');

  await viewer.getByRole('button', { name: '세로 스크롤' }).click();
  await page.waitForTimeout(500);
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3 / 4');
  await expect
    .poll(() => viewer.locator('.viewer-scroll').evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
});

test('이미지를 3쪽에서 직접 연 뒤 세로 스크롤로 바꿔도 3쪽에 남는다', async ({ page }) => {
  await setupFake(page);
  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await page.getByRole('button', { name: 'pages' }).dblclick();
  await page.getByRole('button', { name: '3.png' }).dblclick();
  const viewer = page.getByRole('region', { name: '내부 뷰어' });
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3 / 4');

  await viewer.getByRole('button', { name: '세로 스크롤' }).click();
  await expect
    .poll(() => viewer.locator('.viewer-scroll').evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3 / 4');
  await expect
    .poll(() =>
      viewer.getByRole('img', { name: '3.png' }).evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const container = element.closest('.viewer-scroll')!.getBoundingClientRect();
        return rect.top >= container.top - 2 && rect.top < container.bottom;
      }),
    )
    .toBe(true);
});

test('세로 스크롤에서 다른 보기로 갔다가 다시 세로 스크롤로 돌아와도 위치를 유지한다', async ({
  page,
}) => {
  await setupFake(page);
  const viewer = await openViewer(page);
  await viewer.getByRole('button', { name: '세로 스크롤' }).click();
  await viewer.getByRole('img', { name: '3.png' }).evaluate((element) => {
    element.scrollIntoView({ block: 'start' });
  });
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3 / 4');

  await viewer.getByRole('button', { name: '한 장 보기' }).click();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3 / 4');
  await viewer.getByRole('button', { name: '두 장 보기' }).click();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3-4 / 4');
  await viewer.getByRole('button', { name: '한 장 보기' }).click();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3 / 4');

  await viewer.getByRole('button', { name: '세로 스크롤' }).click();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3 / 4');
  await expect
    .poll(() => viewer.locator('.viewer-scroll').evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
});

test('세로 스크롤로 바꾸면 현재 페이지 위치를 유지한다', async ({ page }) => {
  await setupFake(page);
  const viewer = await openViewer(page);

  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3 / 4');

  await viewer.getByRole('button', { name: '세로 스크롤' }).click();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3 / 4');
  await expect
    .poll(() => viewer.locator('.viewer-scroll').evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  await expect
    .poll(() =>
      viewer.getByRole('img', { name: '3.png' }).evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const container = element.closest('.viewer-scroll')!.getBoundingClientRect();
        return rect.top >= container.top - 2 && rect.top < container.bottom;
      }),
    )
    .toBe(true);
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3 / 4');
});
