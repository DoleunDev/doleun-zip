import { expect, test, type Page } from '@playwright/test';

const ARCHIVE_PATH = 'C:\\Users\\tester\\Downloads\\만화.zip';

const entries = [
  { path: 'readme.md', isDir: false, size: 12 },
  { path: '1권/001.jpg', isDir: false, size: 100 },
];

async function setupFake(page: Page, config: unknown) {
  await page.addInitScript((value) => {
    (window as unknown as { __DOLEUN_FAKE__?: unknown }).__DOLEUN_FAKE__ = value;
  }, config);
}

test('목록 응답이 늦으면 테마 배경과 로딩 표시를 먼저 보여 주고 목록이 오면 바로 바꾼다', async ({
  page,
}, testInfo) => {
  await setupFake(page, {
    launch: [{ action: 'open', paths: [ARCHIVE_PATH] }],
    archives: { [ARCHIVE_PATH]: { entries } },
    listDelayMs: 1200,
  });

  await page.goto('/');

  const loading = page.getByRole('status', { name: '불러오는 중' });
  await expect(loading).toBeVisible();
  await expect(page.getByRole('heading', { name: '만화.zip' })).toHaveCount(0);

  const dark = testInfo.project.use.colorScheme === 'dark';
  await expect(page.locator('html')).toHaveAttribute('data-theme', dark ? 'dark' : 'light');
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(
    dark ? 'rgb(8, 9, 10)' : 'rgb(246, 246, 247)',
  );

  await expect(page.getByRole('heading', { name: '만화.zip' })).toBeVisible();
  await expect(loading).toHaveCount(0);
});

test('설정 읽기가 늦어도 압축 파일 목록은 먼저 표시된다', async ({ page }) => {
  await setupFake(page, {
    launch: [{ action: 'open', paths: [ARCHIVE_PATH] }],
    archives: { [ARCHIVE_PATH]: { entries } },
    listDelayMs: 200,
    settingsDelayMs: 1500,
  });

  await page.goto('/');
  await expect(page.getByRole('heading', { name: '만화.zip' })).toBeVisible();

  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __DOLEUN_FAKE_SETTINGS_RESOLVED__?: boolean })
          .__DOLEUN_FAKE_SETTINGS_RESOLVED__,
    ),
  ).toBeUndefined();
});

test('화면 스크립트가 실행되기 전에 테마 배경색이 칠해진다', async ({ page }, testInfo) => {
  await page.route('**/src/main.tsx', (route) => route.abort());
  await page.goto('/');

  const dark = testInfo.project.use.colorScheme === 'dark';
  await expect(page.locator('html')).toHaveAttribute('data-theme', dark ? 'dark' : 'light');
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor)).toBe(
    dark ? 'rgb(8, 9, 10)' : 'rgb(246, 246, 247)',
  );
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(
    dark ? 'rgb(8, 9, 10)' : 'rgb(246, 246, 247)',
  );
  expect(await page.locator('#root').innerHTML()).toBe('');
});
