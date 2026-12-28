import { expect, test, type Page } from '@playwright/test';
import type { WindowProfile } from '../src/contract';
import { openSettingsFromMenu } from './floating-menu';

const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const ARCHIVE_PATH = 'C:\\Users\\tester\\Downloads\\comic.zip';

const entries = [
  { path: 'pages', isDir: true, size: 0 },
  { path: 'pages/1.png', isDir: false, size: 10 },
  { path: 'pages/2.png', isDir: false, size: 10 },
];
const images = {
  'pages/1.png': PNG_DATA_URL,
  'pages/2.png': PNG_DATA_URL,
};

const APP_PROFILE: WindowProfile = {
  x: 42,
  y: 24,
  width: 900,
  height: 640,
  maximized: false,
};
const VIEWER_PROFILE: WindowProfile = {
  x: 220,
  y: 120,
  width: 1300,
  height: 860,
  maximized: false,
};

interface FakeWindowProfilesState {
  active: 'app' | 'viewer';
  app: WindowProfile | null;
  viewer: WindowProfile | null;
  window: WindowProfile;
}

async function setupFake(page: Page, config: Record<string, unknown> = {}) {
  await page.addInitScript((value) => {
    (window as unknown as { __DOLEUN_FAKE__?: unknown }).__DOLEUN_FAKE__ = value;
  }, {
    pick: ARCHIVE_PATH,
    archives: { [ARCHIVE_PATH]: { entries, images } },
    ...config,
  });
  await page.goto('/');
}

async function openArchive(page: Page, config: Record<string, unknown> = {}) {
  await setupFake(page, config);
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

async function windowProfiles(page: Page): Promise<FakeWindowProfilesState | null> {
  return page.evaluate(
    () =>
      (window as unknown as { __DOLEUN_FAKE_WINDOW_PROFILES__?: FakeWindowProfilesState })
        .__DOLEUN_FAKE_WINDOW_PROFILES__ ?? null,
  );
}

async function profileSwitches(page: Page): Promise<string[]> {
  return page.evaluate(
    () =>
      (window as unknown as { __DOLEUN_FAKE_WINDOW_PROFILE_SWITCHES__?: string[] })
        .__DOLEUN_FAKE_WINDOW_PROFILE_SWITCHES__ ?? [],
  );
}

async function maximizeCount(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      (window as unknown as { __DOLEUN_FAKE_MAXIMIZE_COUNT__?: number })
        .__DOLEUN_FAKE_MAXIMIZE_COUNT__ ?? 0,
  );
}

test('내부 뷰어에 처음 들어가면 앱 프로필을 복사하고 나오면 앱 프로필로 돌아온다', async ({ page }) => {
  const viewer = await openViewer(page, {
    windowProfiles: { app: APP_PROFILE },
  });

  await expect.poll(() => profileSwitches(page)).toEqual(['viewer']);
  let state = await windowProfiles(page);
  expect(state?.active).toBe('viewer');
  expect(state?.app).toEqual(APP_PROFILE);
  expect(state?.viewer).toEqual(APP_PROFILE);
  expect(state?.window).toEqual(APP_PROFILE);

  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);

  await expect.poll(() => profileSwitches(page)).toEqual(['viewer', 'app']);
  state = await windowProfiles(page);
  expect(state?.active).toBe('app');
  expect(state?.window).toEqual(APP_PROFILE);
});

test('내부 뷰어에서 바꾼 최대화 상태는 뷰어 프로필에만 저장되고 다시 들어가면 유지된다', async ({
  page,
}) => {
  const viewer = await openViewer(page, {
    windowProfiles: { app: APP_PROFILE, viewer: VIEWER_PROFILE },
  });
  expect((await windowProfiles(page))?.window).toEqual(VIEWER_PROFILE);

  await page.keyboard.press('Alt+Enter');
  await expect.poll(() => maximizeCount(page)).toBe(1);
  let state = await windowProfiles(page);
  expect(state?.viewer).toEqual({ ...VIEWER_PROFILE, maximized: true });
  expect(state?.window).toEqual({ ...VIEWER_PROFILE, maximized: true });

  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  await expect.poll(() => windowProfiles(page)).toMatchObject({
    active: 'app',
    window: APP_PROFILE,
    app: APP_PROFILE,
    viewer: { ...VIEWER_PROFILE, maximized: true },
  });

  await page.getByRole('button', { name: '1.png' }).dblclick();
  await expect(viewer).toBeVisible();
  await expect.poll(() => windowProfiles(page)).toMatchObject({
    active: 'viewer',
    window: { ...VIEWER_PROFILE, maximized: true },
  });
  expect(await maximizeCount(page)).toBe(1);
});

test('Alt+Enter는 내부 뷰어에서만 최대화 버튼과 같은 동작을 하고 전체화면에서는 무시한다', async ({
  page,
}) => {
  await setupFake(page, {
    windowProfiles: { app: APP_PROFILE, viewer: VIEWER_PROFILE },
  });
  expect(await maximizeCount(page)).toBe(0);

  await page.keyboard.press('Alt+Enter');
  expect(await maximizeCount(page)).toBe(0);

  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await expect(page.getByRole('heading', { name: 'comic.zip' })).toBeVisible();
  await page.keyboard.press('Alt+Enter');
  expect(await maximizeCount(page)).toBe(0);
  expect(await profileSwitches(page)).toEqual([]);

  await openSettingsFromMenu(page);
  await expect(page.getByRole('heading', { name: '설정' })).toBeVisible();
  await page.keyboard.press('Alt+Enter');
  expect(await maximizeCount(page)).toBe(0);
  expect(await profileSwitches(page)).toEqual([]);
  await page.getByRole('button', { name: '뒤로' }).click();

  await page.getByRole('button', { name: 'pages' }).dblclick();
  await page.getByRole('button', { name: '1.png' }).dblclick();
  const viewer = page.getByRole('region', { name: '내부 뷰어' });
  await expect(viewer).toBeVisible();
  await expect.poll(() => profileSwitches(page)).toEqual(['viewer']);

  await page.keyboard.press('Alt+Enter');
  await expect.poll(() => maximizeCount(page)).toBe(1);

  await page.keyboard.down('Alt');
  await page.evaluate(() => {
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        altKey: true,
        repeat: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await page.keyboard.up('Alt');
  expect(await maximizeCount(page)).toBe(1);

  await page.keyboard.press('F11');
  await expect(viewer).toHaveAttribute('data-fullscreen', 'true');
  await page.keyboard.press('Alt+Enter');
  expect(await maximizeCount(page)).toBe(1);
  await expect(viewer).toHaveAttribute('data-fullscreen', 'true');

  await page.keyboard.press('F11');
  await expect(viewer).toHaveAttribute('data-fullscreen', 'false');
  await page.keyboard.press('Alt+Enter');
  await expect.poll(() => maximizeCount(page)).toBe(2);

  await page.getByRole('button', { name: '최대화' }).click();
  await expect.poll(() => maximizeCount(page)).toBe(3);
});

test('전체화면으로 열기 설정은 뷰어 프로필을 먼저 적용하고 F11을 끄면 그대로 돌아온다', async ({
  page,
}) => {
  const viewer = await openViewer(page, {
    settings: { openViewerFullscreen: true },
    windowProfiles: { app: APP_PROFILE, viewer: VIEWER_PROFILE },
  });
  await expect(viewer).toHaveAttribute('data-fullscreen', 'true');
  await expect.poll(() => profileSwitches(page)).toEqual(['viewer']);
  let state = await windowProfiles(page);
  expect(state?.active).toBe('viewer');
  expect(state?.window).toEqual(VIEWER_PROFILE);

  await page.keyboard.press('F11');
  await expect(viewer).toHaveAttribute('data-fullscreen', 'false');
  await expect.poll(() => profileSwitches(page)).toEqual(['viewer']);
  state = await windowProfiles(page);
  expect(state?.window).toEqual(VIEWER_PROFILE);

  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  await expect.poll(() => profileSwitches(page)).toEqual(['viewer', 'app']);
  state = await windowProfiles(page);
  expect(state?.window).toEqual(APP_PROFILE);
});

test('내부 뷰어를 연 채 앱을 다시 시작해도 목록 앱 프로필로 열린다', async ({ page }) => {
  await openViewer(page, {
    windowProfiles: { app: APP_PROFILE, viewer: VIEWER_PROFILE },
  });
  await expect.poll(() => windowProfiles(page)).toMatchObject({ active: 'viewer' });

  await page.reload();

  const state = await windowProfiles(page);
  expect(state?.active).toBe('app');
  expect(state?.app).toEqual(APP_PROFILE);
  expect(state?.window).toEqual(APP_PROFILE);
  expect(state?.viewer).toEqual(VIEWER_PROFILE);
  expect(await profileSwitches(page)).toEqual([]);
});
