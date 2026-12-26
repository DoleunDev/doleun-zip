import { expect, test, type Page } from '@playwright/test';

const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const ARCHIVE_PATH = 'C:\\Users\\tester\\Downloads\\comic.zip';
const LONG_NAME =
  '아주_아주_아주_아주_아주_아주_아주_아주_아주_아주_긴_파일_이름_만화_페이지_001.jpg';

const entries = [
  { path: 'cover.jpg', isDir: false, size: 10 },
  { path: '1권', isDir: true, size: 0 },
  { path: '1권/001화', isDir: true, size: 0 },
  { path: '1권/001화/001.jpg', isDir: false, size: 10 },
  { path: '1권/001화/002.jpg', isDir: false, size: 10 },
  { path: `1권/001화/${LONG_NAME}`, isDir: false, size: 10 },
];
const images = Object.fromEntries(
  entries
    .filter((entry) => !entry.isDir)
    .map((entry) => [entry.path, PNG_DATA_URL]),
);

async function setupFake(page: Page) {
  await page.addInitScript((value) => {
    (window as unknown as { __DOLEUN_FAKE__?: unknown }).__DOLEUN_FAKE__ = value;
  }, {
    pick: ARCHIVE_PATH,
    archives: { [ARCHIVE_PATH]: { entries, images } },
  });
  await page.goto('/');
  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await expect(page.getByRole('heading', { name: 'comic.zip' })).toBeVisible();
}

async function openFromFolder(page: Page, folder: string, name: string) {
  await page.getByRole('button', { name: folder, exact: true }).dblclick();
  await page.getByRole('button', { name, exact: true }).dblclick();
  const viewer = page.getByRole('region', { name: '내부 뷰어' });
  await expect(viewer).toBeVisible();
  return viewer;
}

test('뷰어 위쪽 줄과 보기 버튼을 없애고 하단 상태 표시줄에 폴더·페이지·파일명을 보여 준다', async ({
  page,
}) => {
  await setupFake(page);
  await page.getByRole('button', { name: '1권', exact: true }).dblclick();
  const viewer = await openFromFolder(page, '001화', '002.jpg');

  await expect(viewer.locator('header')).toHaveCount(0);
  await expect(viewer.locator('.viewer-bar')).toHaveCount(0);
  for (const label of [
    '목록으로',
    '한 장 보기',
    '두 장 보기',
    '세로 스크롤',
    '폭 맞춤',
    '높이 맞춤',
    '전체화면',
    '전체화면 종료',
  ]) {
    await expect(viewer.getByRole('button', { name: label })).toHaveCount(0);
  }

  const status = viewer.getByLabel('뷰어 상태');
  await expect(status).toBeVisible();
  await expect(status.locator('.viewer-folder')).toHaveText('1권/001화');
  await expect(status.getByLabel('페이지 위치')).toHaveText('2 / 4');
  await expect(status.locator('.viewer-name')).toHaveText('002.jpg');
  await expect(status).toHaveText(/1권\/001화\s*·\s*2 \/ 4\s*·\s*002\.jpg/);
  await expect(status).not.toHaveAttribute('title');
  await expect(status.locator('[title]')).toHaveCount(0);

  const layout = await status.evaluate((element) => {
    const footer = element.getBoundingClientRect();
    const line = element.querySelector('.viewer-status-line')!.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      display: style.display,
      justifyContent: style.justifyContent,
      centerOffset: Math.abs(
        line.left + line.width / 2 - (footer.left + footer.width / 2),
      ),
      height: footer.height,
    };
  });
  expect(layout.display).toBe('flex');
  expect(layout.justifyContent).toBe('center');
  expect(layout.centerOffset).toBeLessThanOrEqual(1);
  expect(layout.height).toBeLessThanOrEqual(36);

  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
});

test('맨 위 이미지는 폴더 자리에 루트를 표시한다', async ({ page }) => {
  await setupFake(page);
  await page.getByRole('button', { name: 'cover.jpg', exact: true }).dblclick();
  const viewer = page.getByRole('region', { name: '내부 뷰어' });
  await expect(viewer).toBeVisible();

  const status = viewer.getByLabel('뷰어 상태');
  await expect(status.locator('.viewer-folder')).toHaveText('루트');
  await expect(status.getByLabel('페이지 위치')).toHaveText('4 / 4');
  await expect(status.locator('.viewer-name')).toHaveText('cover.jpg');
});

test('좁은 폭에서도 폴더와 페이지를 유지하고 긴 파일명을 먼저 줄임표로 줄인다', async ({
  page,
}) => {
  await setupFake(page);
  await page.getByRole('button', { name: '1권', exact: true }).dblclick();
  await openFromFolder(page, '001화', LONG_NAME);

  const status = page.getByRole('region', { name: '내부 뷰어' }).getByLabel('뷰어 상태');
  await expect(status.locator('.viewer-folder')).toHaveText('1권/001화');
  await expect(status.getByLabel('페이지 위치')).toHaveText('3 / 4');

  const metrics = await status.evaluate((element) => {
    const name = element.querySelector<HTMLElement>('.viewer-name')!;
    const folder = element.querySelector<HTMLElement>('.viewer-folder')!;
    const page = element.querySelector<HTMLElement>('.viewer-page')!;
    return {
      nameTruncated: name.scrollWidth > name.clientWidth,
      nameEllipsis: getComputedStyle(name).textOverflow,
      folderTruncated: folder.scrollWidth > folder.clientWidth,
      pageTruncated: page.scrollWidth > page.clientWidth,
      docOverflow:
        document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  expect(metrics.nameEllipsis).toBe('ellipsis');
  expect(metrics.folderTruncated).toBe(false);
  expect(metrics.pageTruncated).toBe(false);
  expect(metrics.docOverflow).toBeLessThanOrEqual(0);
  const narrow = (page.viewportSize()?.width ?? 1280) <= 560;
  expect(metrics.nameTruncated).toBe(narrow);
});

