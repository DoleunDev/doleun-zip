import { expect, test, type Page } from '@playwright/test';
import { openSettingsFromMenu } from './floating-menu';

const ARCHIVE_PATH = 'C:\\Users\\tester\\Downloads\\만화.zip';

const entries = [
  { path: 'readme.md', isDir: false, size: 12 },
  { path: '1권/001.jpg', isDir: false, size: 100 },
  { path: '1권/2화/003.jpg', isDir: false, size: 300 },
  { path: '2권/표지.png', isDir: false, size: 200 },
  { path: '빈 폴더', isDir: true, size: 0 },
];

async function setupFake(page: Page, config: unknown) {
  await page.addInitScript((value) => {
    (window as unknown as { __DOLEUN_FAKE__?: unknown }).__DOLEUN_FAKE__ = value;
  }, config);
  await page.goto('/');
}

async function openSampleArchive(page: Page) {
  await setupFake(page, {
    pick: ARCHIVE_PATH,
    archives: { [ARCHIVE_PATH]: { entries } },
  });
  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await expect(page.getByRole('heading', { name: '만화.zip' })).toBeVisible();
}

for (const { format, archivePath, entries: formatEntries } of [
  {
    format: '7Z',
    archivePath: 'C:\\Users\\tester\\Downloads\\만화.7z',
    entries: [{ path: 'note.txt', isDir: false, size: 5 }],
  },
  {
    format: 'RAR',
    archivePath: 'C:\\Users\\tester\\Downloads\\만화.rar',
    entries: [{ path: 'note.txt', isDir: false, size: 5 }],
  },
  {
    format: 'TAR',
    archivePath: 'C:\\Users\\tester\\Downloads\\만화.tar',
    entries: [{ path: 'note.txt', isDir: false, size: 5 }],
  },
  {
    format: 'TAR.GZ',
    archivePath: 'C:\\Users\\tester\\Downloads\\만화.tar.gz',
    entries: [{ path: 'note.txt', isDir: false, size: 5 }],
  },
  {
    format: 'GZ',
    archivePath: 'C:\\Users\\tester\\Downloads\\note.txt.gz',
    entries: [{ path: 'note.txt', isDir: false, size: 5 }],
  },
]) {
  test(`opens and extracts a ${format} archive through the same UI flow`, async ({ page }) => {
    await setupFake(page, {
      pick: archivePath,
      archives: { [archivePath]: { entries: formatEntries } },
    });
    await page.getByRole('button', { name: '압축 파일 열기' }).click();

    const displayName = archivePath.split('\\').pop()!;
    await expect(page.getByRole('heading', { name: displayName })).toBeVisible();
    await expect(
      page.getByRole('button', { name: formatEntries[0].path.split('/').pop()!, exact: true }),
    ).toBeVisible();

    await page.getByRole('button', { name: '전체 풀기' }).click();
    await expect(page.getByRole('heading', { name: '풀기 완료' })).toBeVisible();
    await expect(page.getByText('1개 항목을 풀었습니다.')).toBeVisible();
  });
}

test('starts on the home screen and opens a ZIP into an entry list', async ({ page }) => {
  await setupFake(page, {
    pick: ARCHIVE_PATH,
    archives: { [ARCHIVE_PATH]: { entries } },
  });

  await expect(page.getByText('Doleun_Zip')).toBeVisible();
  await expect(page.getByRole('button', { name: '압축 파일 열기' })).toBeVisible();

  await page.getByRole('button', { name: '압축 파일 열기' }).click();

  await expect(page.getByRole('heading', { name: '만화.zip' })).toBeVisible();
  await expect(page.getByRole('button', { name: '1권' })).toBeVisible();
  await expect(page.getByRole('button', { name: '2권' })).toBeVisible();
  await expect(page.getByRole('button', { name: '빈 폴더' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'readme.md' })).toBeVisible();
  await expect(page.getByText('12 B', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '001.jpg' })).toHaveCount(0);
});

test('navigates into folders with double-click and back via the path', async ({ page }) => {
  await openSampleArchive(page);

  await expect(page.getByRole('navigation', { name: '현재 경로' })).toHaveCount(0);

  await page.getByRole('button', { name: '1권' }).dblclick();
  const breadcrumb = page.getByRole('navigation', { name: '현재 경로' });
  await expect(breadcrumb.getByRole('button', { name: '압축 파일 루트' })).toBeVisible();
  await expect(page.getByRole('button', { name: '001.jpg' })).toBeVisible();
  await expect(page.getByRole('button', { name: '2화' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'readme.md' })).toHaveCount(0);
  await expect(breadcrumb.getByRole('button', { name: '1권' })).toHaveAttribute('aria-current', 'page');

  await page.getByRole('button', { name: '2화' }).dblclick();
  await expect(page.getByRole('button', { name: '003.jpg' })).toBeVisible();
  await expect(breadcrumb.getByRole('button', { name: '2화' })).toHaveAttribute('aria-current', 'page');

  await breadcrumb.getByRole('button', { name: '압축 파일 루트' }).click();
  await expect(page.getByRole('navigation', { name: '현재 경로' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'readme.md' })).toBeVisible();
  await expect(page.getByRole('button', { name: '1권' })).toBeVisible();
});

test('shows a Korean error and stays usable when the archive is corrupt', async ({ page }) => {
  const brokenPath = 'C:\\Users\\tester\\Downloads\\broken.zip';
  await setupFake(page, {
    pick: brokenPath,
    archives: {
      [brokenPath]: { error: { code: 'corrupt_archive', message: '손상되었거나 지원하는 압축 형식이 아닙니다.' } },
    },
  });

  await page.getByRole('button', { name: '압축 파일 열기' }).click();

  await expect(page.getByRole('alert')).toHaveText('손상되었거나 지원하는 압축 형식이 아닙니다.');
  await expect(page.getByRole('button', { name: '압축 파일 열기' })).toBeEnabled();
});

test('does nothing when the file picker is cancelled', async ({ page }) => {
  await setupFake(page, { pick: null, archives: {} });

  await page.getByRole('button', { name: '압축 파일 열기' }).click();

  await expect(page.getByRole('heading', { name: '압축 파일 열기' })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('applies DESIGN tokens, prefers-color-scheme, and avoids horizontal overflow', async ({ page }, testInfo) => {
  await openSampleArchive(page);

  const styles = await page.evaluate(() => {
    const body = getComputedStyle(document.body);
    const topbar = getComputedStyle(document.querySelector('.titlebar')!);
    return {
      background: body.backgroundColor,
      color: body.color,
      topbarPosition: topbar.position,
      topbarHeight: topbar.height,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });

  const dark = testInfo.project.use.colorScheme === 'dark';
  expect(styles.background).toBe(dark ? 'rgb(8, 9, 10)' : 'rgb(246, 246, 247)');
  expect(styles.color).toBe(dark ? 'rgb(247, 248, 248)' : 'rgb(24, 24, 27)');
  expect(styles.topbarPosition).toBe('relative');
  expect(styles.topbarHeight).toBe('40px');
  expect(styles.overflow).toBeLessThanOrEqual(0);
});

test('toggles theme and keeps the choice after reload', async ({ page }, testInfo) => {
  await setupFake(page, {
    pick: ARCHIVE_PATH,
    archives: { [ARCHIVE_PATH]: { entries } },
  });

  const dark = testInfo.project.use.colorScheme === 'dark';
  const expectedAfterToggle = dark ? 'light' : 'dark';
  const expectedBackground = expectedAfterToggle === 'dark' ? 'rgb(8, 9, 10)' : 'rgb(246, 246, 247)';

  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-theme', dark ? 'dark' : 'light');

  await openSettingsFromMenu(page);
  await page.getByRole('radio', { name: expectedAfterToggle === 'dark' ? '다크' : '라이트' }).click();

  await expect(html).toHaveAttribute('data-theme', expectedAfterToggle);
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(expectedBackground);
  expect(await page.evaluate(() => localStorage.getItem('doleun-zip.theme'))).toBe(expectedAfterToggle);

  await page.reload();
  await expect(html).toHaveAttribute('data-theme', expectedAfterToggle);
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(expectedBackground);
});
