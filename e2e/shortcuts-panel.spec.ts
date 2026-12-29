import { expect, test, type Locator, type Page } from '@playwright/test';
import { openShortcutsFromMenu, openTitlebarMenu } from './floating-menu';

const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const ARCHIVE_PATH = 'C:\\Users\\tester\\Downloads\\comic.zip';

const entries = [
  { path: 'pages', isDir: true, size: 0 },
  { path: 'pages/1.png', isDir: false, size: 10 },
  { path: 'pages/2.png', isDir: false, size: 10 },
  { path: 'pages/3.png', isDir: false, size: 10 },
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

async function openArchive(page: Page) {
  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await expect(page.getByRole('heading', { name: 'comic.zip' })).toBeVisible();
}

async function enterViewer(page: Page) {
  await page.getByRole('button', { name: 'pages', exact: true }).dblclick();
  await page.getByRole('button', { name: '1.png', exact: true }).dblclick();
  const viewer = page.getByRole('region', { name: '내부 뷰어' });
  await expect(viewer).toBeVisible();
  return viewer;
}

async function fakeFlag(page: Page, name: string) {
  return page.evaluate((key) => {
    return (window as unknown as Record<string, unknown>)[key];
  }, name);
}

async function expectFocusInside(dialog: Locator) {
  await expect
    .poll(() => dialog.evaluate((element) => element.contains(document.activeElement)))
    .toBe(true);
}

async function expectFocusOnMenuButton(page: Page) {
  const button = page.getByRole('button', { name: '메뉴' });
  await expect.poll(() => button.evaluate((element) => element === document.activeElement)).toBe(
    true,
  );
}

async function expectShortcutContent(dialog: Locator) {
  const list = dialog.getByRole('group', { name: '목록 단축키' });
  const viewer = dialog.getByRole('group', { name: '내부 뷰어 단축키' });
  const common = dialog.getByRole('group', { name: '창·공통 단축키' });
  await expect(list).toBeVisible();
  await expect(viewer).toBeVisible();
  await expect(common).toBeVisible();

  for (const key of ['↑', '↓', 'Enter', '→', '←']) {
    await expect(list.getByText(key, { exact: true })).toBeVisible();
  }
  for (const key of [
    '←',
    '→',
    'Home',
    'End',
    'PageUp',
    'PageDown',
    '휠',
    'Ctrl+휠',
    '+',
    '-',
    '0',
    '두 번 클릭',
    '끌기',
    'R',
    'Shift+R',
    'G',
    'Esc',
    'F11',
    'Alt+Enter',
  ]) {
    await expect(viewer.getByText(key, { exact: true })).toBeVisible();
  }
  for (const key of ['Esc', 'Alt+Enter', 'F11']) {
    await expect(common.getByText(key, { exact: true })).toBeVisible();
  }

  await expect(list).toContainText('내부 뷰어');
  await expect(list).toContainText('상위 폴더');
  await expect(viewer).toContainText('50%~400%');
  await expect(viewer).toContainText('25%p');
  await expect(viewer).toContainText('200%');
  await expect(viewer).toContainText('90°');
  await expect(viewer).toContainText('쪽 번호');
  await expect(viewer).toContainText('전체화면');
  await expect(viewer).toContainText('최대화');
  await expect(common).toContainText('내부 뷰어에서만');
  await expect(common).toContainText('앱을 닫');
}

test('홈·목록·뷰어에서 ☰ 메뉴의 단축키 패널을 열고 세 묶음의 단축키를 보여 준다', async ({
  page,
}) => {
  await setupFake(page);

  let dialog = await openShortcutsFromMenu(page);
  await expectShortcutContent(dialog);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  await openArchive(page);
  dialog = await openShortcutsFromMenu(page);
  await expectShortcutContent(dialog);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  const viewer = await enterViewer(page);
  dialog = await openShortcutsFromMenu(page);
  await expectShortcutContent(dialog);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(viewer).toBeVisible();
});

test('단축키 패널은 닫기 버튼·Esc·바깥 클릭으로 닫히고 초점을 ☰ 버튼으로 돌려준다', async ({
  page,
}) => {
  await setupFake(page);

  let dialog = await openShortcutsFromMenu(page);
  await expectFocusInside(dialog);
  await dialog.getByRole('button', { name: '닫기' }).click();
  await expect(dialog).toHaveCount(0);
  await expectFocusOnMenuButton(page);

  dialog = await openShortcutsFromMenu(page);
  await expectFocusInside(dialog);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(await fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBeUndefined();
  await expectFocusOnMenuButton(page);

  dialog = await openShortcutsFromMenu(page);
  await expectFocusInside(dialog);
  await page.locator('.dialog-backdrop').click({ position: { x: 5, y: 5 } });
  await expect(dialog).toHaveCount(0);
  expect(await fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBeUndefined();
  await expectFocusOnMenuButton(page);
});

test('단축키 패널이 열려 있는 동안 뒤쪽 목록·뷰어·전역 단축키는 동작하지 않고 Esc는 패널만 닫는다', async ({
  page,
}) => {
  await setupFake(page);
  await openArchive(page);

  let dialog = await openShortcutsFromMenu(page);
  await expectFocusInside(dialog);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('button', { name: 'pages', exact: true })).toBeVisible();
  await expect(dialog).toBeVisible();
  await expectFocusInside(dialog);

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(await fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBeUndefined();
  await expectFocusOnMenuButton(page);

  const viewer = await enterViewer(page);
  const position = viewer.getByLabel('페이지 위치');
  const frame = viewer.locator('.viewer-frame');
  await expect(position).toHaveText('1 / 3');

  dialog = await openShortcutsFromMenu(page);
  await expectFocusInside(dialog);
  for (const key of [
    'ArrowRight',
    'ArrowLeft',
    'Home',
    'End',
    'PageUp',
    'PageDown',
    'g',
    'r',
    'Shift+R',
    '+',
    '-',
    '0',
    'F11',
    'Alt+Enter',
  ]) {
    await page.keyboard.press(key);
  }
  await expect(position).toHaveText('1 / 3');
  await expect(viewer.getByRole('img', { name: '1.png' })).toBeVisible();
  await expect(viewer.getByRole('textbox', { name: '쪽 번호' })).toHaveCount(0);
  await expect(frame).toHaveAttribute('data-zoom', '100');
  await expect(frame).toHaveAttribute('data-rotation', '0');
  await expect(viewer).toHaveAttribute('data-fullscreen', 'false');
  expect(await fakeFlag(page, '__DOLEUN_FAKE_MAXIMIZE_COUNT__')).toBeUndefined();

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(viewer).toBeVisible();
  expect(await fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBeUndefined();
  await expectFocusOnMenuButton(page);

  await page.keyboard.press('ArrowRight');
  await expect(position).toHaveText('2 / 3');
});

test('압축 풀기 작업이 진행 중이어도 ☰ 메뉴에서 단축키 패널을 열 수 있다', async ({ page }) => {
  await setupFake(page, {
    extract: { [ARCHIVE_PATH]: { delayMs: 800 } },
  });
  await openArchive(page);
  await page.getByRole('button', { name: '전체 풀기' }).click();
  await expect(page.getByRole('heading', { name: '푸는 중' })).toBeVisible();

  const dialog = await openShortcutsFromMenu(page);
  await expect(dialog).toBeVisible();
  await expect(page.getByRole('heading', { name: '푸는 중' })).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '풀기 완료' })).toBeVisible({
    timeout: 10000,
  });
});

test('단축키 패널은 좁은 창에서도 가로 넘침 없이 안에서 스크롤되고 대화상자 시각 기준을 따른다', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 480 });
  await setupFake(page);
  const dialog = await openShortcutsFromMenu(page);

  const metrics = await dialog.evaluate((element) => {
    const style = getComputedStyle(element);
    const backdropStyle = getComputedStyle(element.parentElement!);
    return {
      overflowY: style.overflowY,
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
      borderRadius: style.borderRadius,
      backgroundColor: style.backgroundColor,
      borderTopColor: style.borderTopColor,
      backdropFilter:
        backdropStyle.backdropFilter || backdropStyle.getPropertyValue('-webkit-backdrop-filter'),
      documentOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      rect: element.getBoundingClientRect().toJSON() as {
        left: number;
        right: number;
      },
    };
  });

  expect(metrics.overflowY).toBe('auto');
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
  expect(metrics.documentOverflow).toBeLessThanOrEqual(0);
  expect(metrics.rect.left).toBeGreaterThanOrEqual(0);
  expect(metrics.rect.right).toBeLessThanOrEqual(390);
  expect(metrics.borderRadius).toBe('12px');
  expect(metrics.backdropFilter).toContain('blur');

  const tokens = await page.evaluate(() => {
    const probe = document.createElement('div');
    probe.style.backgroundColor = 'var(--surface)';
    probe.style.borderColor = 'var(--line)';
    document.body.appendChild(probe);
    const style = getComputedStyle(probe);
    const result = { surface: style.backgroundColor, line: style.borderColor };
    probe.remove();
    return result;
  });
  expect(metrics.backgroundColor).toBe(tokens.surface);
  expect(metrics.borderTopColor).toBe(tokens.line);

  const scrolled = await dialog.evaluate((element) => {
    element.scrollTop = 120;
    return element.scrollTop;
  });
  expect(scrolled).toBeGreaterThan(0);
});

test('☰ 메뉴는 홈 화면에서도 단축키 항목을 보여 준다', async ({ page }) => {
  await setupFake(page);
  await openTitlebarMenu(page);
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: '단축키' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: '단축키' })).toBeEnabled();
});
