import { expect, test, type Page } from '@playwright/test';

const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const ARCHIVE_PATH = 'C:\\Users\\tester\\Downloads\\collection.zip';

const entries = [
  { path: 'a-root.png', isDir: false, size: 10 },
  { path: 'b', isDir: true, size: 0 },
  { path: 'b/b1.png', isDir: false, size: 10 },
  { path: 'b/b2.png', isDir: false, size: 10 },
  { path: 'b/b3.png', isDir: false, size: 10 },
  { path: 'c', isDir: true, size: 0 },
  { path: 'c/c1.png', isDir: false, size: 10 },
  { path: 'c/c2.png', isDir: false, size: 10 },
  { path: 'z-root.png', isDir: false, size: 10 },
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
  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await expect(page.getByRole('heading', { name: 'collection.zip' })).toBeVisible();
  await page.getByRole('button', { name: 'b' }).dblclick();
  await page.getByRole('button', { name: 'b2.png' }).dblclick();
  const viewer = page.getByRole('region', { name: '내부 뷰어' });
  await expect(viewer).toBeVisible();
  return viewer;
}

test('Home·End·PageUp·PageDown으로 폴더 첫·마지막 페이지와 이웃 폴더 첫 페이지로 이동한다', async ({
  page,
}) => {
  const viewer = await setupFake(page);
  const position = viewer.getByLabel('페이지 위치');

  await expect(position).toHaveText('3 / 7');
  await expect(viewer.getByRole('img', { name: 'b2.png' })).toBeVisible();

  await page.keyboard.press('Home');
  await expect(position).toHaveText('2 / 7');
  await expect(viewer.getByRole('img', { name: 'b1.png' })).toBeVisible();

  await page.keyboard.press('PageUp');
  await expect(position).toHaveText('1 / 7');
  await expect(viewer.getByRole('img', { name: 'a-root.png' })).toBeVisible();

  await page.keyboard.press('PageUp');
  await expect(position).toHaveText('1 / 7');

  await page.keyboard.press('End');
  await expect(position).toHaveText('1 / 7');

  await page.keyboard.press('PageDown');
  await expect(position).toHaveText('2 / 7');

  await page.keyboard.press('End');
  await expect(position).toHaveText('4 / 7');
  await expect(viewer.getByRole('img', { name: 'b3.png' })).toBeVisible();

  await page.keyboard.press('PageDown');
  await expect(position).toHaveText('5 / 7');
  await expect(viewer.getByRole('img', { name: 'c1.png' })).toBeVisible();

  await page.keyboard.press('End');
  await expect(position).toHaveText('6 / 7');

  await page.keyboard.press('PageDown');
  await expect(position).toHaveText('7 / 7');
  await expect(viewer.getByRole('img', { name: 'z-root.png' })).toBeVisible();

  await page.keyboard.press('PageDown');
  await expect(position).toHaveText('7 / 7');

  await page.keyboard.press('PageUp');
  await expect(position).toHaveText('5 / 7');

  await page.keyboard.press('Home');
  await expect(position).toHaveText('5 / 7');

  await page.keyboard.press('Control+Home');
  await expect(position).toHaveText('5 / 7');

  await page.getByRole('button', { name: '메뉴' }).click();
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('PageDown');
  await expect(position).toHaveText('5 / 7');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(viewer).toBeVisible();

  await page.keyboard.press('PageDown');
  await expect(position).toHaveText('7 / 7');
});

test('두 장 보기에서도 폴더 첫·마지막 페이지가 들어 있는 두 장 묶음으로 이동한다', async ({
  page,
}) => {
  const viewer = await setupFake(page, { settings: { defaultViewMode: 'double' } });
  const position = viewer.getByLabel('페이지 위치');

  await expect(position).toHaveText('3-4 / 7');
  await expect(viewer.getByRole('img', { name: 'b2.png' })).toBeVisible();
  await expect(viewer.getByRole('img', { name: 'b3.png' })).toBeVisible();

  await page.keyboard.press('Home');
  await expect(position).toHaveText('1-2 / 7');
  await expect(viewer.getByRole('img', { name: 'a-root.png' })).toBeVisible();
  await expect(viewer.getByRole('img', { name: 'b1.png' })).toBeVisible();

  await page.keyboard.press('End');
  await expect(position).toHaveText('3-4 / 7');

  await page.keyboard.press('PageDown');
  await expect(position).toHaveText('5-6 / 7');
  await expect(viewer.getByRole('img', { name: 'c1.png' })).toBeVisible();

  await page.keyboard.press('PageUp');
  await expect(position).toHaveText('1-2 / 7');
});

test('세로 스크롤 모드에서도 폴더 이동 단축키로 해당 페이지에 스크롤한다', async ({ page }) => {
  const viewer = await setupFake(page, { settings: { defaultViewMode: 'vertical' } });
  const position = viewer.getByLabel('페이지 위치');
  const scrollTop = () => viewer.locator('.viewer-scroll').evaluate((element) => element.scrollTop);
  const imageInView = (name: string) =>
    viewer.getByRole('img', { name }).evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const container = element.closest('.viewer-scroll')!.getBoundingClientRect();
      return rect.top >= container.top - 2 && rect.top < container.bottom;
    });

  await expect(position).toHaveText('3 / 7');
  await expect.poll(scrollTop).toBeGreaterThan(0);

  await page.keyboard.press('End');
  await expect(position).toHaveText('4 / 7');
  await expect.poll(() => imageInView('b3.png')).toBe(true);

  await page.keyboard.press('PageDown');
  await expect(position).toHaveText('5 / 7');
  await expect.poll(() => imageInView('c1.png')).toBe(true);

  await page.keyboard.press('PageUp');
  await expect(position).toHaveText('2 / 7');
  await expect.poll(() => imageInView('b1.png')).toBe(true);

  await page.keyboard.press('End');
  await expect(position).toHaveText('4 / 7');
  await expect.poll(() => imageInView('b3.png')).toBe(true);
});
