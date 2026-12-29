import { expect, test, type Page } from '@playwright/test';
import { openSettingsFromMenu } from './floating-menu';

const ARCHIVE_PATH = 'C:\\Users\\tester\\Downloads\\만화.zip';
const DEFAULT_DESTINATION = 'C:\\Users\\tester\\Downloads\\만화';
const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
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

  await openSettingsFromMenu(page);
  await expect(page.getByRole('heading', { name: '설정' })).toBeVisible();
  await expect(page.getByRole('tab', { name: '일반' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('radio', { name: '시스템 따라가기' })).toBeChecked();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  await page.getByRole('radio', { name: '다크' }).click();
  await expect(html).toHaveAttribute('data-theme', 'dark');
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(
    'rgb(8, 9, 10)',
  );

  await page.reload();
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await openSettingsFromMenu(page);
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
  await openSettingsFromMenu(page);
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

test('작업 완료 동작을 폴더 자동 열기로 고르면 완료 후 폴더가 열리고 설정이 유지된다', async ({
  page,
}) => {
  await setupFake(page, {
    pick: ARCHIVE_PATH,
    archives: { [ARCHIVE_PATH]: { entries } },
  });
  await openSettingsFromMenu(page);
  await page.getByRole('tab', { name: '풀기·압축' }).click();
  await expect(page.getByRole('radio', { name: '폴더 자동 열기' })).not.toBeChecked();
  await page.getByRole('radio', { name: '폴더 자동 열기' }).click();
  await page.reload();
  await openSettingsFromMenu(page);
  await expect(page.getByRole('tab', { name: '일반' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: '풀기·압축' }).click();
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

test('작업 완료 동작을 조용히 닫기로 고르면 완료 화면 없이 창 닫기를 요청한다', async ({
  page,
}) => {
  await openArchive(page);
  await openSettingsFromMenu(page);
  await page.getByRole('tab', { name: '풀기·압축' }).click();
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

test('설정 화면은 일반·풀기·압축·뷰어 탭으로 나뉘고 열 때마다 일반부터 보인다', async ({
  page,
}) => {
  await setupFake(page, {
    pick: ARCHIVE_PATH,
    archives: { [ARCHIVE_PATH]: { entries } },
  });
  const noOverflow = async () => {
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  };

  await openSettingsFromMenu(page);
  const general = page.getByRole('tab', { name: '일반' });
  const archiveTab = page.getByRole('tab', { name: '풀기·압축' });
  const viewerTab = page.getByRole('tab', { name: '뷰어' });
  await expect(general).toHaveAttribute('aria-selected', 'true');
  await expect(archiveTab).toHaveAttribute('aria-selected', 'false');
  await expect(viewerTab).toHaveAttribute('aria-selected', 'false');
  await expect(page.getByRole('radio', { name: '시스템 따라가기' })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: '자동 업데이트 확인' })).toBeVisible();
  await expect(
    page.getByRole('checkbox', { name: '지원하는 압축 파일을 Doleun_Zip과 연결' }),
  ).toBeVisible();
  await expect(page.getByText('작업 완료 동작')).toHaveCount(0);
  await noOverflow();

  await archiveTab.click();
  await expect(archiveTab).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('group', { name: '작업 완료 동작' })).toBeVisible();
  await expect(page.getByRole('radio', { name: '완료 화면' })).toBeChecked();
  await expect(page.getByText('풀기 완료 동작')).toHaveCount(0);
  await noOverflow();

  await viewerTab.click();
  await expect(viewerTab).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('group', { name: '기본 보기 방식' })).toBeVisible();
  await expect(page.getByRole('group', { name: '기본 화면 맞춤' })).toBeVisible();
  await expect(page.getByRole('group', { name: '두 장 보기 방향' })).toBeVisible();
  await expect(page.getByRole('group', { name: '전체화면으로 열기' })).toBeVisible();
  await expect(page.getByRole('group', { name: '확대·회전 유지' })).toBeVisible();
  await expect(page.getByRole('radio', { name: '한 장 보기' })).toBeChecked();
  await expect(page.getByRole('radio', { name: '높이 맞춤' })).toBeChecked();
  await expect(page.getByRole('radio', { name: '왼쪽 → 오른쪽' })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: '뷰어를 전체화면으로 열기' })).not.toBeChecked();
  await expect(
    page.getByRole('checkbox', { name: '페이지를 넘길 때 확대·회전 유지' }),
  ).toBeChecked();
  await noOverflow();

  await page.getByRole('button', { name: '뒤로' }).click();
  await openSettingsFromMenu(page);
  await expect(general).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('radio', { name: '시스템 따라가기' })).toBeVisible();
  await expect(page.getByRole('group', { name: '기본 보기 방식' })).toHaveCount(0);
});

test('뷰어 기본 설정을 저장하면 다시 켜도 유지되고 다음에 뷰어를 열 때부터 적용된다', async ({
  page,
}) => {
  const viewerEntries = [
    { path: 'folder', isDir: true, size: 0 },
    { path: 'folder/1.jpg', isDir: false, size: 10 },
    { path: 'folder/2.jpg', isDir: false, size: 10 },
    { path: 'folder/3.jpg', isDir: false, size: 10 },
  ];
  const viewerImages = {
    'folder/1.jpg': PNG_DATA_URL,
    'folder/2.jpg': PNG_DATA_URL,
    'folder/3.jpg': PNG_DATA_URL,
  };
  await setupFake(page, {
    pick: ARCHIVE_PATH,
    archives: { [ARCHIVE_PATH]: { entries: viewerEntries, images: viewerImages } },
  });
  await openSettingsFromMenu(page);
  await page.getByRole('tab', { name: '뷰어' }).click();
  await page.getByRole('radio', { name: '두 장 보기' }).click();
  await page.getByRole('radio', { name: '폭 맞춤' }).click();
  await page.getByRole('checkbox', { name: '뷰어를 전체화면으로 열기' }).check();
  await page
    .getByRole('checkbox', { name: '페이지를 넘길 때 확대·회전 유지' })
    .uncheck();
  await page.getByRole('tab', { name: '풀기·압축' }).click();
  await page.getByRole('radio', { name: '조용히 닫기' }).click();

  await expect
    .poll(() =>
      page.evaluate(() => {
        const saved = localStorage.getItem('doleun-zip.settings');
        return saved ? JSON.parse(saved) : null;
      }),
    )
    .toMatchObject({
      defaultViewMode: 'double',
      defaultFitMode: 'width',
      openViewerFullscreen: true,
      keepZoomRotationOnPageTurn: false,
      completionAction: 'close_silently',
    });

  await page.reload();
  await openSettingsFromMenu(page);
  await expect(page.getByRole('tab', { name: '일반' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: '뷰어' }).click();
  await expect(page.getByRole('radio', { name: '두 장 보기' })).toBeChecked();
  await expect(page.getByRole('radio', { name: '폭 맞춤' })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: '뷰어를 전체화면으로 열기' })).toBeChecked();
  await expect(
    page.getByRole('checkbox', { name: '페이지를 넘길 때 확대·회전 유지' }),
  ).not.toBeChecked();
  await page.getByRole('tab', { name: '풀기·압축' }).click();
  await expect(page.getByRole('radio', { name: '조용히 닫기' })).toBeChecked();
  await page.getByRole('button', { name: '뒤로' }).click();

  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await expect(page.getByRole('heading', { name: '만화.zip' })).toBeVisible();
  await page.getByRole('button', { name: 'folder' }).dblclick();
  await page.getByRole('button', { name: '1.jpg' }).dblclick();
  let viewer = page.getByRole('region', { name: '내부 뷰어' });
  await expect(viewer).toBeVisible();
  await expect(viewer.locator('.viewer-stage')).toHaveAttribute('data-mode', 'double');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('1-2 / 3');
  await expect(viewer.getByRole('img', { name: '1.jpg' })).toHaveAttribute('data-fit', 'width');
  await expect(viewer.getByRole('img', { name: '2.jpg' })).toHaveAttribute('data-fit', 'width');
  await expect
    .poll(() => viewer.getAttribute('data-fullscreen'))
    .toBe('true');
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);

  await openSettingsFromMenu(page);
  await page.getByRole('tab', { name: '뷰어' }).click();
  await page.getByRole('radio', { name: '세로 스크롤' }).click();
  await page.getByRole('radio', { name: '높이 맞춤' }).click();
  await page.getByRole('checkbox', { name: '뷰어를 전체화면으로 열기' }).uncheck();
  await page.getByRole('checkbox', { name: '페이지를 넘길 때 확대·회전 유지' }).check();
  await page.getByRole('button', { name: '뒤로' }).click();
  await page.getByRole('button', { name: '1.jpg' }).dblclick();
  viewer = page.getByRole('region', { name: '내부 뷰어' });
  await expect(viewer).toHaveAttribute('data-fullscreen', 'false');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('1 / 3');
  await expect(viewer.locator('.viewer-stage')).toHaveAttribute('data-mode', 'vertical');
});

test('확대·회전 유지 키가 없는 기존 설정도 기본 켜짐으로 읽는다', async ({ page }) => {
  await setupFake(page, {
    pick: ARCHIVE_PATH,
    archives: { [ARCHIVE_PATH]: { entries } },
  });
  await page.evaluate(() => {
    localStorage.setItem('doleun-zip.settings', JSON.stringify({ theme: 'light' }));
  });
  await page.reload();
  await openSettingsFromMenu(page);
  await page.getByRole('tab', { name: '뷰어' }).click();
  await expect(
    page.getByRole('checkbox', { name: '페이지를 넘길 때 확대·회전 유지' }),
  ).toBeChecked();
});
