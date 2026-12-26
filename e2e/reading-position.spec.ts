import { expect, test, type Page } from '@playwright/test';

const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const ARCHIVE_PATH = 'C:\\Users\\tester\\Downloads\\comic.zip';

const entries = [
  { path: 'pages', isDir: true, size: 0 },
  { path: 'pages/1.png', isDir: false, size: 10 },
  { path: 'pages/2.png', isDir: false, size: 10 },
  { path: 'pages/3.png', isDir: false, size: 10 },
];
const images = {
  'pages/1.png': PNG_DATA_URL,
  'pages/2.png': PNG_DATA_URL,
  'pages/3.png': PNG_DATA_URL,
};

async function setupFake(page: Page) {
  await page.addInitScript((value) => {
    (window as unknown as { __DOLEUN_FAKE__?: unknown }).__DOLEUN_FAKE__ = value;
  }, {
    pick: ARCHIVE_PATH,
    archives: { [ARCHIVE_PATH]: { entries, images } },
  });
  await page.goto('/');
}

async function openArchiveFromHome(page: Page) {
  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await expect(page.getByRole('heading', { name: 'comic.zip' })).toBeVisible();
}

test('본 마지막 이미지 위치를 저장하고 이어서 보기 버튼과 이미지 더블클릭이 그대로 동작한다', async ({
  page,
}) => {
  await setupFake(page);
  await openArchiveFromHome(page);
  await expect(page.getByRole('button', { name: /이어서 보기/ })).toHaveCount(0);

  await page.getByRole('button', { name: 'pages' }).dblclick();
  await page.getByRole('button', { name: '2.png' }).dblclick();
  const viewer = page.getByRole('region', { name: '내부 뷰어' });
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('2 / 3');
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);

  await expect(page.getByRole('button', { name: '이어서 보기 (2쪽)' })).toBeVisible();

  await page.getByRole('button', { name: '3.png' }).dblclick();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3 / 3');
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  await expect(page.getByRole('button', { name: '이어서 보기 (3쪽)' })).toBeVisible();

  await page.getByRole('button', { name: '이어서 보기 (3쪽)' }).click();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3 / 3');
  await expect(viewer.getByRole('img', { name: '3.png' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);

  await page.getByRole('button', { name: '1.png' }).dblclick();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('1 / 3');
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  await expect(page.getByRole('button', { name: '이어서 보기 (1쪽)' })).toBeVisible();

  await page.reload();
  await openArchiveFromHome(page);
  await expect(page.getByRole('button', { name: '이어서 보기 (1쪽)' })).toBeVisible();
  await page.getByRole('button', { name: '이어서 보기 (1쪽)' }).click();
  await expect(page.getByRole('region', { name: '내부 뷰어' }).getByLabel('페이지 위치')).toHaveText(
    '1 / 3',
  );
});
