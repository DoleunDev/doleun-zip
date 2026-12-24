import { expect, test, type Page } from '@playwright/test';

const ARCHIVE_PATH = 'C:\\Users\\tester\\Downloads\\만화.zip';
const DEFAULT_DESTINATION = 'C:\\Users\\tester\\Downloads\\만화';
const entries = [
  { path: 'readme.md', isDir: false, size: 12 },
  { path: 'folder/001.jpg', isDir: false, size: 100 },
];

async function setupFake(page: Page, config: unknown) {
  await page.addInitScript((value) => {
    (window as unknown as { __DOLEUN_FAKE__?: unknown }).__DOLEUN_FAKE__ = value;
  }, config);
  await page.goto('/');
}

async function openArchive(page: Page) {
  await setupFake(page, {
    pick: ARCHIVE_PATH,
    archives: { [ARCHIVE_PATH]: { entries } },
  });
  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await expect(page.getByRole('heading', { name: '만화.zip' })).toBeVisible();
}

test('설정에서 테마를 고르면 즉시 적용되고 다시 열어도 유지된다', async ({ page }, testInfo) => {
  await setupFake(page, {
    pick: ARCHIVE_PATH,
    archives: { [ARCHIVE_PATH]: { entries } },
  });
  const html = page.locator('html');
  const osDark = testInfo.project.use.colorScheme === 'dark';

  await expect(html).toHaveAttribute('data-theme', osDark ? 'dark' : 'light');

  await page.getByRole('button', { name: '설정' }).click();
  await expect(page.getByRole('heading', { name: '설정' })).toBeVisible();
  await expect(page.getByRole('radio', { name: '시스템 따라가기' })).toBeChecked();
  await expect(page.getByRole('radio', { name: '완료 화면' })).toBeChecked();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  await page.getByRole('radio', { name: '다크' }).click();
  await expect(html).toHaveAttribute('data-theme', 'dark');
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(
    'rgb(15, 15, 17)',
  );

  await page.reload();
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: '설정' }).click();
  await expect(page.getByRole('radio', { name: '다크' })).toBeChecked();

  await page.getByRole('radio', { name: '라이트' }).click();
  await expect(html).toHaveAttribute('data-theme', 'light');
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(
    'rgb(246, 246, 247)',
  );

  await page.getByRole('radio', { name: '시스템 따라가기' }).click();
  await expect(html).toHaveAttribute('data-theme', osDark ? 'dark' : 'light');
});

test('저장된 테마를 화면을 그리기 전에 적용해 첫 화면이 깜빡이지 않는다', async ({ page }) => {
  await setupFake(page, {
    pick: ARCHIVE_PATH,
    archives: { [ARCHIVE_PATH]: { entries } },
  });
  await page.getByRole('button', { name: '설정' }).click();
  await page.getByRole('radio', { name: '다크' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  await page.addInitScript(() => {
    const holder = window as unknown as {
      __THEME_FIRST__?: { theme: string | null; rootMounted: boolean } | null;
    };
    holder.__THEME_FIRST__ = null;
    const record = () => {
      if (holder.__THEME_FIRST__ !== null) return;
      const root = document.getElementById('root');
      holder.__THEME_FIRST__ = {
        theme: document.documentElement?.dataset?.theme ?? null,
        rootMounted: Boolean(root && root.firstElementChild),
      };
    };
    new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (
          mutation.type === 'attributes' &&
          (mutation.target as Element).getAttribute('data-theme')
        ) {
          record();
        }
      }
    }).observe(document, {
      attributes: true,
      subtree: true,
      attributeFilter: ['data-theme'],
    });
  });

  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const first = await page.evaluate(
    () =>
      (window as unknown as { __THEME_FIRST__?: { theme: string | null; rootMounted: boolean } })
        .__THEME_FIRST__,
  );
  expect(first?.theme).toBe('dark');
  expect(first?.rootMounted).toBe(false);
});

test('예전 버전의 테마 저장값을 설정으로 옮겨 첫 화면부터 유지한다', async ({ page }) => {
  await setupFake(page, {
    pick: ARCHIVE_PATH,
    archives: { [ARCHIVE_PATH]: { entries } },
  });
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('doleun-zip.theme', 'dark');
  });

  await page.reload();

  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect
    .poll(() =>
      page.evaluate(() => {
        const saved = localStorage.getItem('doleun-zip.settings');
        return saved ? JSON.parse(saved).theme : null;
      }),
    )
    .toBe('dark');
});

test('풀기 완료 동작을 폴더 자동 열기로 고르면 완료 후 폴더가 열리고 설정이 유지된다', async ({
  page,
}) => {
  await setupFake(page, {
    pick: ARCHIVE_PATH,
    archives: { [ARCHIVE_PATH]: { entries } },
  });
  await page.getByRole('button', { name: '설정' }).click();
  await page.getByRole('radio', { name: '폴더 자동 열기' }).click();
  await page.reload();
  await page.getByRole('button', { name: '설정' }).click();
  await expect(page.getByRole('radio', { name: '폴더 자동 열기' })).toBeChecked();
  await page.getByRole('button', { name: '뒤로' }).click();

  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await expect(page.getByRole('heading', { name: '만화.zip' })).toBeVisible();
  await page.getByRole('button', { name: '전체 풀기' }).click();

  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __DOLEUN_FAKE_REVEALED__?: string[] })
            .__DOLEUN_FAKE_REVEALED__ ?? [],
      ),
    )
    .toEqual([DEFAULT_DESTINATION]);
  await expect(page.getByRole('heading', { name: '풀기 완료' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '만화.zip' })).toBeVisible();
});

test('풀기 완료 동작을 조용히 닫기로 고르면 완료 화면 없이 창 닫기를 요청한다', async ({
  page,
}) => {
  await openArchive(page);
  await page.getByRole('button', { name: '설정' }).click();
  await page.getByRole('radio', { name: '조용히 닫기' }).click();
  await page.getByRole('button', { name: '뒤로' }).click();

  await page.getByRole('button', { name: '전체 풀기' }).click();

  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __DOLEUN_FAKE_CLOSED__?: boolean }).__DOLEUN_FAKE_CLOSED__,
      ),
    )
    .toBe(true);
  await expect(page.getByRole('heading', { name: '풀기 완료' })).toHaveCount(0);
});
