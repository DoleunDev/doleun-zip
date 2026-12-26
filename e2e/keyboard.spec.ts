import { expect, test, type Page } from '@playwright/test';
import { openSettingsFromMenu } from './floating-menu';

const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const DOWNLOADS = 'C:\\Users\\tester\\Downloads';
const ARCHIVE_PATH = `${DOWNLOADS}\\comic.zip`;
const FOLDER = `${DOWNLOADS}\\folder`;

const entries = [
  { path: 'pages', isDir: true, size: 0 },
  { path: 'pages/1.png', isDir: false, size: 10 },
  { path: 'pages/2.png', isDir: false, size: 10 },
];
const images = {
  'pages/1.png': PNG_DATA_URL,
  'pages/2.png': PNG_DATA_URL,
};

async function setupFake(page: Page, config: unknown) {
  await page.addInitScript((value) => {
    (window as unknown as { __DOLEUN_FAKE__?: unknown }).__DOLEUN_FAKE__ = value;
  }, config);
  await page.goto('/');
}

async function fakeFlag(page: Page, name: string) {
  return page.evaluate((key) => {
    return (window as unknown as Record<string, unknown>)[key];
  }, name);
}

async function openArchive(page: Page, config: Record<string, unknown> = {}) {
  await setupFake(page, {
    pick: ARCHIVE_PATH,
    archives: { [ARCHIVE_PATH]: { entries, images } },
    ...config,
  });
  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await expect(page.getByRole('heading', { name: 'comic.zip' })).toBeVisible();
}

async function openViewer(page: Page, config: Record<string, unknown> = {}) {
  await openArchive(page, config);
  await page.getByRole('button', { name: 'pages' }).dblclick();
  await page.getByRole('button', { name: '1.png' }).dblclick();
  const viewer = page.getByRole('region', { name: '내부 뷰어' });
  await expect(viewer).toBeVisible();
  return viewer;
}

async function dropPaths(page: Page, paths: string[]) {
  await page.evaluate((values) => {
    const transfer = new DataTransfer();
    transfer.setData('application/x-doleun-paths', JSON.stringify(values));
    window.dispatchEvent(
      new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }),
    );
  }, paths);
}

test('뷰어에서 F11로 전체화면을 켜고 끄며 Esc는 전체화면을 풀고 목록으로 돌아간다', async ({
  page,
}) => {
  const viewer = await openViewer(page);
  await expect(viewer).toHaveAttribute('data-fullscreen', 'false');

  await page.keyboard.press('F11');
  await expect(viewer).toHaveAttribute('data-fullscreen', 'true');
  await expect
    .poll(() => page.evaluate(() => document.fullscreenElement !== null))
    .toBe(true);

  await page.keyboard.press('F11');
  await expect(viewer).toHaveAttribute('data-fullscreen', 'false');
  await expect
    .poll(() => page.evaluate(() => document.fullscreenElement !== null))
    .toBe(false);

  await page.keyboard.press('F11');
  await expect(viewer).toHaveAttribute('data-fullscreen', 'true');

  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => document.fullscreenElement === null))
    .toBe(true);
  await expect(page.getByRole('heading', { name: 'comic.zip' })).toBeVisible();
});

test('뷰어에서 메뉴를 연 채 Esc를 누르면 메뉴만 닫히고 뷰어는 유지된다', async ({ page }) => {
  const viewer = await openViewer(page);
  await page.getByRole('button', { name: '메뉴' }).click();
  await expect(page.getByRole('menu')).toBeVisible();

  await page.keyboard.press('Escape');

  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(viewer).toBeVisible();
});

test('메인·목록·설정 화면의 F11은 아무 동작도 하지 않는다', async ({ page }) => {
  await setupFake(page, {
    pick: ARCHIVE_PATH,
    archives: { [ARCHIVE_PATH]: { entries, images } },
  });
  const noFullscreen = async () => {
    expect(await page.evaluate(() => document.fullscreenElement === null)).toBe(true);
    await expect(page.getByRole('region', { name: '내부 뷰어' })).toHaveCount(0);
  };

  await page.keyboard.press('F11');
  await noFullscreen();

  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await expect(page.getByRole('heading', { name: 'comic.zip' })).toBeVisible();
  await page.keyboard.press('F11');
  await noFullscreen();

  await openSettingsFromMenu(page);
  await expect(page.getByRole('heading', { name: '설정' })).toBeVisible();
  await page.keyboard.press('F11');
  await noFullscreen();
  await expect(page.getByRole('heading', { name: '설정' })).toBeVisible();
  expect(await fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBeUndefined();
});

test('설정 화면에서 Esc를 누르면 앱을 닫지 않고 이전 화면으로 돌아간다', async ({ page }) => {
  await openArchive(page);
  await openSettingsFromMenu(page);
  await expect(page.getByRole('heading', { name: '설정' })).toBeVisible();

  await page.keyboard.press('Escape');

  await expect(page.getByRole('heading', { name: '설정' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'comic.zip' })).toBeVisible();
  expect(await fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBeUndefined();
});

test('시작·목록 화면에서 Esc를 누르면 앱을 닫는다', async ({ page }) => {
  await setupFake(page, {});
  await page.keyboard.press('Escape');
  await expect.poll(() => fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBe(true);
});

test('목록 화면에서 Esc를 누르면 앱을 닫는다', async ({ page }) => {
  await openArchive(page);
  await page.keyboard.press('Escape');
  await expect.poll(() => fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBe(true);
});

test('풀기 작업이 진행 중이면 Esc를 눌러도 앱을 닫지 않는다', async ({ page }) => {
  await openArchive(page, {
    extract: { [ARCHIVE_PATH]: { delayMs: 800 } },
  });
  await page.getByRole('button', { name: '전체 풀기' }).click();
  await expect(page.getByRole('heading', { name: '푸는 중' })).toBeVisible();

  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);

  expect(await fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBeUndefined();
  await expect(page.getByRole('heading', { name: '푸는 중' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '풀기 완료' })).toBeVisible({
    timeout: 10000,
  });
});

test('ZIP 압축하기 작업이 진행 중이면 Esc를 눌러도 앱을 닫지 않는다', async ({ page }) => {
  await setupFake(page, {
    folders: [FOLDER],
    create: { fileCount: 2, delayMs: 800 },
  });
  await dropPaths(page, [FOLDER]);
  const dialog = page.getByRole('dialog', { name: 'ZIP으로 압축하기' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '압축하기' }).click();
  await expect(page.getByRole('heading', { name: '압축하기 진행 중' })).toBeVisible();

  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);

  expect(await fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBeUndefined();
  await expect(page.getByRole('heading', { name: '압축하기 완료' })).toBeVisible({
    timeout: 10000,
  });
});

test('비밀번호 대화상자에서 Esc를 누르면 작업을 취소하고 대화상자를 닫는다', async ({ page }) => {
  await setupFake(page, {
    pick: ARCHIVE_PATH,
    archives: { [ARCHIVE_PATH]: { entries, password: 'secret' } },
  });
  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  const dialog = page.getByRole('dialog', { name: '비밀번호가 필요합니다' });
  await expect(dialog).toBeVisible();

  await page.keyboard.press('Escape');

  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '압축 파일 열기' })).toBeVisible();
  expect(await fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBeUndefined();
});

test('이름 충돌 대화상자에서 Esc를 누르면 작업을 취소하고 이미 풀린 파일은 남긴다', async ({
  page,
}) => {
  const conflictEntries = [
    { path: '001.png', isDir: false, size: 10 },
    { path: '002.png', isDir: false, size: 10 },
    { path: '003.png', isDir: false, size: 10 },
  ];
  await openArchive(page, {
    archives: { [ARCHIVE_PATH]: { entries: conflictEntries, images: {} } },
    extract: { [ARCHIVE_PATH]: { conflicts: ['002.png'], delayMs: 10 } },
  });
  await page.getByRole('button', { name: '전체 풀기' }).click();
  const dialog = page.getByRole('dialog', { name: '같은 이름의 파일이 있습니다' });
  await expect(dialog).toBeVisible();

  await page.keyboard.press('Escape');

  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '풀기 중단됨' })).toBeVisible();
  await expect(page.getByText('중단됨: 이미 1개 풀림')).toBeVisible();
  expect(await fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBeUndefined();
  expect(await fakeFlag(page, '__DOLEUN_FAKE_CANCELLED__')).toHaveLength(1);
});

test('ZIP 이름 대화상자에서 Esc를 누르면 압축하기를 취소하고 대화상자를 닫는다', async ({
  page,
}) => {
  await setupFake(page, {
    folders: [FOLDER],
  });
  await dropPaths(page, [FOLDER]);
  const dialog = page.getByRole('dialog', { name: 'ZIP으로 압축하기' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('압축 파일 이름').focus();

  await page.keyboard.press('Escape');

  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '압축 파일 열기' })).toBeVisible();
  expect(await fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBeUndefined();
  expect(await fakeFlag(page, '__DOLEUN_FAKE_CREATE_REQUESTS__')).toBeUndefined();
});

test('ZIP 이름 충돌 대화상자에서 Esc를 누르면 압축하기를 취소한다', async ({ page }) => {
  const existing = `${DOWNLOADS}\\folder.zip`;
  await setupFake(page, {
    folders: [FOLDER],
    existingPaths: [existing],
    create: { fileCount: 2, delayMs: 100 },
  });
  await dropPaths(page, [FOLDER]);
  await page
    .getByRole('dialog', { name: 'ZIP으로 압축하기' })
    .getByRole('button', { name: '압축하기' })
    .click();
  const conflict = page.getByRole('dialog', { name: '같은 이름의 ZIP 파일이 있습니다' });
  await expect(conflict).toBeVisible();

  await page.keyboard.press('Escape');

  await expect(conflict).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '압축하기 중단됨' })).toBeVisible();
  expect(await fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBeUndefined();
  expect(await fakeFlag(page, '__DOLEUN_FAKE_CANCELLED__')).toHaveLength(1);
});
