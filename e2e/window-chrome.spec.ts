import { expect, test, type Page } from '@playwright/test';
import { openTitlebarMenu } from './floating-menu';

const ARCHIVE_PATH = 'C:\\Users\\tester\\Downloads\\만화.zip';
const entries = [
  { path: 'readme.md', isDir: false, size: 12 },
  { path: '1권/001.jpg', isDir: false, size: 100 },
  { path: '2권/표지.png', isDir: false, size: 200 },
  { path: '빈 폴더', isDir: true, size: 0 },
];

async function setupFake(page: Page) {
  await page.addInitScript((value) => {
    (window as unknown as { __DOLEUN_FAKE__?: unknown }).__DOLEUN_FAKE__ = value;
  }, {
    pick: ARCHIVE_PATH,
    archives: { [ARCHIVE_PATH]: { entries } },
  });
  await page.goto('/');
}

async function openArchive(page: Page) {
  await setupFake(page);
  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await expect(page.getByRole('heading', { name: '만화.zip' })).toBeVisible();
}

async function fakeWindowState(page: Page) {
  return page.evaluate(() => {
    const state = window as unknown as {
      __DOLEUN_FAKE_CLOSED__?: boolean;
      __DOLEUN_FAKE_MINIMIZED__?: boolean;
      __DOLEUN_FAKE_MAXIMIZE_COUNT__?: number;
      __DOLEUN_FAKE_DRAG_COUNT__?: number;
    };
    return {
      closed: state.__DOLEUN_FAKE_CLOSED__ === true,
      minimized: state.__DOLEUN_FAKE_MINIMIZED__ === true,
      maximizeCount: state.__DOLEUN_FAKE_MAXIMIZE_COUNT__ ?? 0,
      dragCount: state.__DOLEUN_FAKE_DRAG_COUNT__ ?? 0,
    };
  });
}

test('custom titlebar centers the file name once and handles window controls and dragging', async ({
  page,
}) => {
  await openArchive(page);

  const heading = page.getByRole('heading', { name: '만화.zip' });
  await expect(heading).toHaveCount(1);
  const centered = await page.evaluate(() => {
    const titlebar = document.querySelector('.titlebar')!;
    const filename = document.querySelector('.titlebar-filename')!;
    const titlebarRect = titlebar.getBoundingClientRect();
    const filenameRect = filename.getBoundingClientRect();
    return {
      display: getComputedStyle(titlebar).display,
      centerOffset: Math.abs(
        filenameRect.left + filenameRect.width / 2 - (titlebarRect.left + titlebarRect.width / 2),
      ),
    };
  });
  expect(centered.display).toBe('grid');
  expect(centered.centerOffset).toBeLessThanOrEqual(1);

  await expect(page.getByText('Doleun_Zip')).toBeVisible();

  let state = await fakeWindowState(page);
  await page.getByRole('button', { name: '메뉴' }).click();
  expect((await fakeWindowState(page)).dragCount).toBe(state.dragCount);
  await page.keyboard.press('Escape');

  await page.locator('.titlebar-left .brand').click();
  state = await fakeWindowState(page);
  expect(state.dragCount).toBe(1);

  await page.getByRole('button', { name: '최소화' }).click();
  expect((await fakeWindowState(page)).minimized).toBe(true);

  await page.getByRole('button', { name: '최대화' }).click();
  await page.locator('.titlebar-left .brand').dblclick();
  expect((await fakeWindowState(page)).maximizeCount).toBe(2);

  await page.getByRole('button', { name: '닫기' }).click();
  expect((await fakeWindowState(page)).closed).toBe(true);
});

test('hamburger menu contains secondary actions and closes on outside click or Escape', async ({
  page,
}) => {
  await openArchive(page);
  const menu = page.getByRole('menu');

  await openTitlebarMenu(page);
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem')).toHaveCount(3);
  await expect(menu.getByRole('menuitem', { name: '다른 파일 열기' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: '단축키' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: '설정' })).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);

  await openTitlebarMenu(page);
  await page.getByRole('heading', { name: '만화.zip' }).click();
  await expect(menu).toHaveCount(0);

  await openTitlebarMenu(page);
  await page.getByRole('menuitem', { name: '설정' }).click();
  await expect(page.getByRole('heading', { name: '설정' })).toBeVisible();
  await expect(menu).toHaveCount(0);

  await page.getByRole('button', { name: '뒤로' }).click();
  await expect(page.getByRole('heading', { name: '설정' })).toHaveCount(0);
});

test('archive action bar stays compact and status bar tracks counts and selection', async ({
  page,
}) => {
  await openArchive(page);

  const actionBar = page.locator('.action-bar');
  const primary = actionBar.getByRole('button', { name: '전체 풀기' });
  const selectionActions = actionBar.locator('.selection-actions');
  await expect(primary).toBeVisible();
  await expect(selectionActions).toHaveCSS('visibility', 'hidden');
  await expect(page.getByRole('navigation', { name: '현재 경로' })).toHaveCount(0);
  const primaryBefore = await primary.boundingBox();

  const status = page.locator('.status-bar');
  await expect(status).toContainText('4개 항목');
  await expect(status).toContainText('총 312 B');
  await expect(status).not.toContainText('선택');

  await page.getByRole('checkbox', { name: 'readme.md 선택' }).check();
  await expect(selectionActions).toHaveCSS('visibility', 'visible');
  await expect(actionBar.getByRole('button', { name: '선택 항목 풀기' })).toBeVisible();
  await expect(actionBar.getByRole('button', { name: '다른 폴더에 풀기' })).toBeVisible();
  await expect(status).toContainText('4개 항목 · 1개 선택됨');
  await expect(status).toContainText('총 312 B · 선택 12 B');

  const primaryAfter = await primary.boundingBox();
  expect(primaryAfter!.x).toBeCloseTo(primaryBefore!.x, 1);
  expect(primaryAfter!.y).toBeCloseTo(primaryBefore!.y, 1);

  await page.getByRole('checkbox', { name: 'readme.md 선택' }).uncheck();
  await expect(selectionActions).toHaveCSS('visibility', 'hidden');
  await expect(status).not.toContainText('선택됨');
  await expect(status).not.toContainText('선택 ');

  await page.getByRole('button', { name: '1권' }).dblclick();
  await expect(page.getByRole('navigation', { name: '현재 경로' })).toBeVisible();
  await expect(page.getByRole('button', { name: '압축 파일 루트' })).toBeVisible();
  await expect(status).toContainText('1개 항목');
  await expect(status).toContainText('총 100 B');
});
