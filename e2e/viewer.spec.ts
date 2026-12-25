import { expect, test, type Page } from '@playwright/test';

const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const entries = [
  { path: 'pages', isDir: true, size: 0 },
  { path: 'pages/1.png', isDir: false, size: 10 },
  { path: 'pages/2.png', isDir: false, size: 10 },
  { path: 'pages/10.png', isDir: false, size: 10 },
  { path: 'pages/note.txt', isDir: false, size: 10 },
  { path: 'other', isDir: true, size: 0 },
  { path: 'other/3.png', isDir: false, size: 10 },
  { path: 'cover.jpg', isDir: false, size: 10 },
  { path: 'readme.md', isDir: false, size: 12 },
];

const images = {
  'pages/1.png': PNG_DATA_URL,
  'pages/2.png': PNG_DATA_URL,
  'pages/10.png': PNG_DATA_URL,
  'other/3.png': PNG_DATA_URL,
  'cover.jpg': PNG_DATA_URL,
};

type ReadRequest = { archivePath: string; entryPath: string; password: string | null };

async function setupFake(page: Page, config: unknown) {
  await page.addInitScript((value) => {
    (window as unknown as { __DOLEUN_FAKE__?: unknown }).__DOLEUN_FAKE__ = value;
  }, config);
  await page.goto('/');
}

async function readRequests(page: Page): Promise<ReadRequest[]> {
  return page.evaluate(
    () =>
      (window as unknown as { __DOLEUN_FAKE_READ_REQUESTS__?: ReadRequest[] })
        .__DOLEUN_FAKE_READ_REQUESTS__ ?? [],
  );
}

async function openPagesArchive(page: Page, extension: 'zip' | '7z' | 'rar') {
  const archivePath = `C:\\Users\\tester\\Downloads\\comic.${extension}`;
  await setupFake(page, {
    pick: archivePath,
    archives: { [archivePath]: { entries, images } },
  });
  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await expect(page.getByRole('heading', { name: `comic.${extension}` })).toBeVisible();
  await page.getByRole('button', { name: 'pages' }).dblclick();
}

for (const extension of ['zip', '7z', 'rar'] as const) {
  test(`이미지를 더블클릭하면 전체 이미지 순서로 ${extension.toUpperCase()} 내부 뷰어에서 넘긴다`, async ({
    page,
  }) => {
    await openPagesArchive(page, extension);

    await page.getByRole('button', { name: '2.png' }).dblclick();

    const viewer = page.getByRole('region', { name: '내부 뷰어' });
    await expect(viewer).toBeVisible();
    await expect(viewer.getByLabel('페이지 위치')).toHaveText('4 / 5');

    const secondImage = viewer.getByRole('img', { name: '2.png' });
    await expect(secondImage).toBeVisible();
    await expect
      .poll(() =>
        secondImage.evaluate((element) => {
          const image = element as HTMLImageElement;
          return image.complete && image.naturalWidth > 0;
        }),
      )
      .toBe(true);

    const firstReads = await readRequests(page);
    expect(firstReads).toHaveLength(1);
    expect(firstReads[0].entryPath).toBe('pages/2.png');

    await page.keyboard.press('ArrowRight');
    await expect(viewer.getByLabel('페이지 위치')).toHaveText('5 / 5');
    await expect(viewer.getByRole('img', { name: '10.png' })).toBeVisible();
    await expect.poll(async () => (await readRequests(page)).length).toBe(2);

    await page.keyboard.press('ArrowRight');
    await expect(viewer.getByLabel('페이지 위치')).toHaveText('5 / 5');

    await viewer.getByRole('button', { name: '이전 이미지' }).click();
    await expect(viewer.getByLabel('페이지 위치')).toHaveText('4 / 5');
    await page.keyboard.press('ArrowLeft');
    await expect(viewer.getByLabel('페이지 위치')).toHaveText('3 / 5');
    await expect(viewer.getByRole('img', { name: '1.png' })).toBeVisible();
    await page.keyboard.press('ArrowLeft');
    await expect(viewer.getByLabel('페이지 위치')).toHaveText('2 / 5');
    await expect(viewer.getByRole('img', { name: '3.png' })).toBeVisible();
    await page.keyboard.press('ArrowLeft');
    await expect(viewer.getByLabel('페이지 위치')).toHaveText('1 / 5');
    await expect(viewer.getByRole('img', { name: 'cover.jpg' })).toBeVisible();
    await expect(viewer.getByRole('button', { name: '이전 이미지' })).toBeDisabled();

    await expect(viewer.getByRole('button', { name: '높이 맞춤' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(viewer.getByRole('img', { name: 'cover.jpg' })).toHaveAttribute('data-fit', 'height');
    await viewer.getByRole('button', { name: '폭 맞춤' }).click();
    await expect(viewer.getByRole('button', { name: '폭 맞춤' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(viewer.getByRole('img', { name: 'cover.jpg' })).toHaveAttribute(
      'data-fit',
      'width',
    );

    await viewer.getByRole('button', { name: '전체화면' }).click();
    await expect(viewer.getByRole('button', { name: '전체화면 종료' })).toBeVisible();

    const viewerOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(viewerOverflow).toBeLessThanOrEqual(0);

    await viewer.getByRole('button', { name: '목록으로' }).click();
    await expect(page.getByRole('region', { name: '내부 뷰어' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: `comic.${extension}` })).toBeVisible();
    await expect(page.getByRole('button', { name: 'note.txt' })).toBeVisible();
  });
}

test('비이미지 항목을 더블클릭하면 안내만 띄우고 선택 풀기는 그대로 쓸 수 있다', async ({
  page,
}) => {
  const archivePath = 'C:\\Users\\tester\\Downloads\\comic.zip';
  await setupFake(page, {
    pick: archivePath,
    archives: { [archivePath]: { entries, images } },
  });
  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await expect(page.getByRole('heading', { name: 'comic.zip' })).toBeVisible();

  await page.getByRole('button', { name: 'readme.md' }).dblclick();

  await expect(page.getByRole('alert')).toHaveText('내부에서 열 수 없는 형식입니다.');
  await expect(page.getByRole('region', { name: '내부 뷰어' })).toHaveCount(0);
  expect(await readRequests(page)).toHaveLength(0);

  await page.getByRole('checkbox', { name: 'readme.md 선택' }).check();
  await page.getByRole('button', { name: '선택 항목 풀기' }).click();

  await expect(page.getByRole('heading', { name: '풀기 완료' })).toBeVisible();
  const requests = await page.evaluate(
    () =>
      (window as unknown as { __DOLEUN_FAKE_EXTRACT_REQUESTS__?: { entries: string[] | null }[] })
        .__DOLEUN_FAKE_EXTRACT_REQUESTS__ ?? [],
  );
  expect(requests[0].entries).toEqual(['readme.md']);
});
