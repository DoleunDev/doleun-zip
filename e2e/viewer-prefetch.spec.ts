import { expect, test, type Locator, type Page } from '@playwright/test';

const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const ARCHIVE_PATH = 'C:\\Users\\tester\\Downloads\\comic.zip';

const entries = [
  { path: 'pages', isDir: true, size: 0 },
  ...Array.from({ length: 10 }, (_, index) => ({
    path: `pages/${index + 1}.png`,
    isDir: false,
    size: 10,
  })),
];
const images = Object.fromEntries(
  entries
    .filter((entry) => !entry.isDir)
    .map((entry) => [entry.path, PNG_DATA_URL]),
);

type ReadRequest = { archivePath: string; entryPath: string; password: string | null };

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

async function readRequests(page: Page): Promise<ReadRequest[]> {
  return page.evaluate(
    () =>
      (window as unknown as { __DOLEUN_FAKE_READ_REQUESTS__?: ReadRequest[] })
        .__DOLEUN_FAKE_READ_REQUESTS__ ?? [],
  );
}

function delayAll(paths: string[], ms: number): Record<string, number> {
  return Object.fromEntries(paths.map((path) => [path, ms]));
}

function pageImagePaths(names: number[]): string[] {
  return names.map((name) => `pages/${name}.png`).sort();
}

async function openViewer(page: Page, imageName: string) {
  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await expect(page.getByRole('heading', { name: 'comic.zip' })).toBeVisible();
  await page.getByRole('button', { name: 'pages', exact: true }).dblclick();
  await page.getByRole('button', { name: imageName, exact: true }).dblclick();
  const viewer = page.getByRole('region', { name: '내부 뷰어' });
  await expect(viewer).toBeVisible();
  return viewer;
}

async function watchLoadingText(target: Locator) {
  await target.evaluate((element) => {
    const host = element as HTMLElement & { __loadingTextSeen?: boolean };
    host.__loadingTextSeen = host.textContent?.includes('불러오는 중…') ?? false;
    const check = () => {
      if (element.textContent?.includes('불러오는 중…')) host.__loadingTextSeen = true;
    };
    const observer = new MutationObserver(check);
    observer.observe(element, { childList: true, subtree: true, characterData: true });
    (window as unknown as { __viewerLoadingObserver?: MutationObserver }).__viewerLoadingObserver =
      observer;
  });
}

async function sawLoadingText(target: Locator): Promise<boolean> {
  return target.evaluate(
    (element) => (element as HTMLElement & { __loadingTextSeen?: boolean }).__loadingTextSeen ?? false,
  );
}

test('한 장 보기에서 앞뒤 3장을 미리 읽고 넘길 때 불러오는 중을 보여 주지 않는다', async ({
  page,
}) => {
  const allPaths = entries.filter((entry) => !entry.isDir).map((entry) => entry.path);
  await setupFake(page, { readDelays: delayAll(allPaths, 80) });
  const viewer = await openViewer(page, '5.png');

  await expect.poll(async () => (await readRequests(page)).length).toBe(7);
  const initial = await readRequests(page);
  expect(initial.map((request) => request.entryPath).sort()).toEqual(pageImagePaths([2, 3, 4, 5, 6, 7, 8]));
  await page.waitForTimeout(200);

  await watchLoadingText(viewer);
  await page.keyboard.press('ArrowRight');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('6 / 10');
  await expect(viewer.getByRole('img', { name: '6.png' })).toBeVisible();
  expect(await sawLoadingText(viewer)).toBe(false);

  await page.keyboard.press('ArrowLeft');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('5 / 10');
  await page.keyboard.press('ArrowLeft');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('4 / 10');
  await expect(viewer.getByRole('img', { name: '4.png' })).toBeVisible();
  expect(await sawLoadingText(viewer)).toBe(false);
});

test('두 장 보기에서도 같은 전체 이미지 순서로 미리 읽는다', async ({ page }) => {
  const allPaths = entries.filter((entry) => !entry.isDir).map((entry) => entry.path);
  await setupFake(page, {
    settings: { defaultViewMode: 'double' },
    readDelays: delayAll(allPaths, 80),
  });
  const viewer = await openViewer(page, '4.png');

  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3-4 / 10');
  await expect.poll(async () => (await readRequests(page)).length).toBe(7);
  const initial = await readRequests(page);
  expect(initial.map((request) => request.entryPath).sort()).toEqual(pageImagePaths([1, 2, 3, 4, 5, 6, 7]));
  await page.waitForTimeout(200);

  await watchLoadingText(viewer);
  await viewer.getByRole('button', { name: '다음 이미지' }).click();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('5-6 / 10');
  await expect(viewer.getByRole('img', { name: '5.png' })).toBeVisible();
  await expect(viewer.getByRole('img', { name: '6.png' })).toBeVisible();
  expect(await sawLoadingText(viewer)).toBe(false);

  await viewer.getByRole('button', { name: '이전 이미지' }).click();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3-4 / 10');
  await expect(viewer.getByRole('img', { name: '3.png' })).toBeVisible();
  await expect(viewer.getByRole('img', { name: '4.png' })).toBeVisible();
  expect(await sawLoadingText(viewer)).toBe(false);
});

test('세로 스크롤에서도 앞뒤 3장만 먼저 읽고 다음 사진은 바로 보여 준다', async ({ page }) => {
  const allPaths = entries.filter((entry) => !entry.isDir).map((entry) => entry.path);
  await setupFake(page, {
    settings: { defaultViewMode: 'vertical' },
    readDelays: delayAll(allPaths, 80),
  });
  const viewer = await openViewer(page, '5.png');

  await expect(viewer.getByLabel('페이지 위치')).toHaveText('5 / 10');
  await expect.poll(async () => (await readRequests(page)).length).toBe(7);
  const initial = await readRequests(page);
  expect(initial.map((request) => request.entryPath).sort()).toEqual(pageImagePaths([2, 3, 4, 5, 6, 7, 8]));
  expect(await readRequests(page)).toHaveLength(7);
  await expect(viewer.locator('.viewer-scroll-page')).toHaveCount(10);
  await expect
    .poll(() =>
      viewer.locator('.viewer-scroll-page img').evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute('alt')),
      ),
    )
    .toEqual(['2.png', '3.png', '4.png', '5.png', '6.png', '7.png', '8.png']);
  await page.waitForTimeout(200);

  const nextPage = viewer.locator('[data-page-index="5"]');
  await watchLoadingText(nextPage);
  await nextPage.evaluate((element) => element.scrollIntoView({ block: 'start' }));
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('6 / 10');
  await expect(viewer.getByRole('img', { name: '6.png' })).toBeVisible();
  expect(await sawLoadingText(nextPage)).toBe(false);
  await expect
    .poll(() =>
      viewer.locator('[data-page-index="8"] img').evaluate((element) => {
        const image = element as HTMLImageElement;
        return image.complete && image.naturalWidth > 0;
      }),
    )
    .toBe(true);

  await viewer.locator('[data-page-index="9"]').evaluate((element) => {
    element.scrollIntoView({ block: 'start' });
  });
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('10 / 10');
  await expect
    .poll(async () => (await readRequests(page)).map((request) => request.entryPath))
    .toEqual(expect.arrayContaining(['pages/9.png', 'pages/10.png']));
  await expect
    .poll(() => viewer.locator('[data-page-index="9"] img').getAttribute('alt'))
    .toBe('10.png');
});

test('비밀번호가 걸린 압축 파일도 같은 비밀번호로 미리 읽는다', async ({ page }) => {
  const allPaths = entries.filter((entry) => !entry.isDir).map((entry) => entry.path);
  await setupFake(page, {
    archives: { [ARCHIVE_PATH]: { entries, images, password: 'secret' } },
    readDelays: delayAll(allPaths, 80),
  });
  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  const dialog = page.getByRole('dialog', { name: '비밀번호가 필요합니다' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('비밀번호').fill('secret');
  await dialog.getByRole('button', { name: '확인' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'comic.zip' })).toBeVisible();
  await page.getByRole('button', { name: 'pages', exact: true }).dblclick();
  await page.getByRole('button', { name: '5.png', exact: true }).dblclick();
  const viewer = page.getByRole('region', { name: '내부 뷰어' });
  await expect(viewer).toBeVisible();

  await expect.poll(async () => (await readRequests(page)).length).toBe(7);
  const initial = await readRequests(page);
  expect(initial.map((request) => request.entryPath).sort()).toEqual(pageImagePaths([2, 3, 4, 5, 6, 7, 8]));
  expect(initial.every((request) => request.password === 'secret')).toBe(true);
  await page.waitForTimeout(200);

  await watchLoadingText(viewer);
  await page.keyboard.press('ArrowRight');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('6 / 10');
  await expect(viewer.getByRole('img', { name: '6.png' })).toBeVisible();
  expect(await sawLoadingText(viewer)).toBe(false);
});

test('한도 초과로 버려진 사진은 다시 필요해지면 다시 읽는다', async ({ page }) => {
  await setupFake(page);
  const viewer = await openViewer(page, '5.png');

  await expect.poll(async () => (await readRequests(page)).length).toBe(7);
  await page.waitForTimeout(100);
  expect(
    (await readRequests(page)).filter((request) => request.entryPath === 'pages/2.png'),
  ).toHaveLength(1);

  await page.keyboard.press('ArrowLeft');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('4 / 10');
  await expect
    .poll(
      async () =>
        (await readRequests(page)).filter((request) => request.entryPath === 'pages/2.png')
          .length,
    )
    .toBe(2);

  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('2 / 10');
  await expect(viewer.getByRole('img', { name: '2.png' })).toBeVisible();
});

test('빠르게 여러 장을 넘겨도 동시에 시작하는 읽기 요청이 한도 안에 머문다', async ({
  page,
}) => {
  const allPaths = entries.filter((entry) => !entry.isDir).map((entry) => entry.path);
  await setupFake(page, { readDelays: delayAll(allPaths, 400) });
  const viewer = await openViewer(page, '5.png');

  await expect.poll(async () => (await readRequests(page)).length).toBe(7);
  await page.evaluate(() => {
    for (let index = 0; index < 5; index += 1) {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true }));
    }
  });
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('10 / 10');
  expect(await readRequests(page)).toHaveLength(7);

  await expect
    .poll(async () => (await readRequests(page)).length)
    .toBeGreaterThanOrEqual(9);
  await expect(viewer.getByRole('img', { name: '10.png' })).toBeVisible();
});

test('미리 읽기 실패는 현재 사진과 넘김을 막지 않고 실패한 항목은 다시 읽는다', async ({
  page,
}) => {
  const failingImages = { ...images };
  delete (failingImages as Record<string, string>)['pages/3.png'];
  await setupFake(page, {
    archives: { [ARCHIVE_PATH]: { entries, images: failingImages } },
  });
  const viewer = await openViewer(page, '2.png');

  await expect(viewer.getByRole('img', { name: '2.png' })).toBeVisible();
  await expect
    .poll(async () => (await readRequests(page)).length)
    .toBeGreaterThanOrEqual(5);
  await page.waitForTimeout(100);
  expect(await viewer.locator('.viewer-error').count()).toBe(0);

  await page.keyboard.press('ArrowRight');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3 / 10');
  await expect(viewer.getByRole('alert')).toHaveText('항목을 읽을 수 없습니다.');
  await expect
    .poll(
      async () =>
        (await readRequests(page)).filter((request) => request.entryPath === 'pages/3.png')
          .length,
    )
    .toBe(2);

  await page.keyboard.press('ArrowRight');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('4 / 10');
  await expect(viewer.getByRole('img', { name: '4.png' })).toBeVisible();
});
