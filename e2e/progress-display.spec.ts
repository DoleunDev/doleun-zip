import { expect, test, type Page } from '@playwright/test';

const DOWNLOADS = 'C:\\Users\\tester\\Downloads';
const ARCHIVE = `${DOWNLOADS}\\만화.zip`;
const FOLDER = `${DOWNLOADS}\\만화`;
const BIG_SIZE = 4 * 1024 * 1024;
const LONG_DELAY_MS = 6000;

async function openProgressWindow(
  page: Page,
  config: unknown,
  action: 'extract_here' | 'extract_each' | 'create_zip',
  path: string,
) {
  await page.setViewportSize({ width: 400, height: 180 });
  await page.addInitScript((value) => {
    (window as unknown as { __DOLEUN_FAKE__?: unknown }).__DOLEUN_FAKE__ = value;
  }, config);
  const params = new URLSearchParams({ progress: action, path });
  await page.goto(`/?${params.toString()}`);
}

async function setupMain(page: Page, config: unknown) {
  await page.addInitScript((value) => {
    (window as unknown as { __DOLEUN_FAKE__?: unknown }).__DOLEUN_FAKE__ = value;
  }, config);
  await page.goto('/');
  await expect(page.locator('.app')).toBeVisible();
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

async function expectProgressDetails(
  page: Page,
  barName: string,
  totalBytes: number,
) {
  const progressbar = page.getByRole('progressbar', { name: barName });
  await expect(progressbar).toBeVisible();
  await expect(progressbar).toHaveAttribute('aria-valuemax', String(totalBytes));
  await expect(page.getByText(/진행 시간 \d{2}:\d{2}/)).toBeVisible();
  await expect(page.getByText(/처리 속도 .+\/초/)).toBeVisible();
  await expect(page.getByText('남은 시간 계산 중…')).toBeVisible();
  await expect(page.getByText(/남은 시간 약 \d+초 남음/)).toBeVisible({ timeout: 10000 });
}

async function expectProgressWindowFits(page: Page) {
  const overflow = await page
    .locator('.progress-window-body')
    .evaluate((element) => element.scrollHeight - element.clientHeight);
  expect(overflow).toBeLessThanOrEqual(0);
}

test('진행 창 풀기에 용량 기준 진행률·진행 시간·남은 시간·처리 속도를 보여 준다', async ({
  page,
}) => {
  await openProgressWindow(
    page,
    {
      archives: {
        [ARCHIVE]: {
          entries: [
            { path: 'first.bin', isDir: false, size: BIG_SIZE / 2 },
            { path: 'second.bin', isDir: false, size: BIG_SIZE / 2 },
          ],
        },
      },
      extract: { [ARCHIVE]: { delayMs: LONG_DELAY_MS / 2 } },
      settings: { completionAction: 'show_completion' },
    },
    'extract_here',
    ARCHIVE,
  );

  await expect(page.getByRole('heading', { name: '풀기 진행 중' })).toBeVisible();
  await expectProgressDetails(page, '풀기 진행률', BIG_SIZE);
  await expect(page.getByText('first.bin')).toBeVisible();
  await expectProgressWindowFits(page);
  await page.getByRole('button', { name: '취소' }).click();
  await expect(page.getByRole('heading', { name: '풀기 중단됨' })).toBeVisible();
});

test('메인 화면 풀기 진행 카드에 용량 기준 진행률·진행 시간·남은 시간·처리 속도를 보여 준다', async ({
  page,
}) => {
  await setupMain(page, {
    pick: ARCHIVE,
    archives: {
      [ARCHIVE]: {
        entries: [{ path: 'big.bin', isDir: false, size: BIG_SIZE }],
      },
    },
    extract: { [ARCHIVE]: { delayMs: LONG_DELAY_MS } },
  });

  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await expect(page.getByRole('heading', { name: '만화.zip' })).toBeVisible();
  await page.getByRole('button', { name: '전체 풀기' }).click();
  await expect(page.getByRole('heading', { name: '푸는 중' })).toBeVisible();
  await expectProgressDetails(page, '풀기 진행률', BIG_SIZE);
  await page.getByRole('button', { name: '취소' }).click();
  await expect(page.getByRole('heading', { name: '풀기 중단됨' })).toBeVisible();
});

test('메인 화면 파일명 폴더에 풀기 진행 카드에 같은 형식의 진행 정보를 보여 준다', async ({
  page,
}) => {
  await setupMain(page, {
    launch: [{ action: 'extract_each', paths: [ARCHIVE] }],
    archives: {
      [ARCHIVE]: {
        entries: [{ path: 'big.bin', isDir: false, size: BIG_SIZE }],
      },
    },
    extract: { [ARCHIVE]: { delayMs: LONG_DELAY_MS } },
  });

  await expect(page.getByRole('heading', { name: '파일명 폴더에 풀기 중' })).toBeVisible();
  await expectProgressDetails(page, '파일명 폴더에 풀기 진행률', BIG_SIZE);
  await page.getByRole('button', { name: '취소' }).click();
  await expect(page.getByRole('heading', { name: '파일명 폴더에 풀기 결과' })).toBeVisible();
});

test('진행 창 압축하기에 용량 기준 진행률·진행 시간·남은 시간·처리 속도를 보여 준다', async ({
  page,
}) => {
  await openProgressWindow(
    page,
    {
      folders: [FOLDER],
      create: { fileCount: 2, totalBytes: BIG_SIZE, delayMs: LONG_DELAY_MS / 2 },
      settings: { completionAction: 'show_completion' },
    },
    'create_zip',
    FOLDER,
  );

  const dialog = page.getByRole('dialog', { name: 'ZIP으로 압축하기' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '압축하기' }).click();
  await expect(page.getByRole('heading', { name: '압축하기 진행 중' })).toBeVisible();
  await expectProgressDetails(page, '압축하기 진행률', BIG_SIZE);
  await expect(page.getByText('만화/1')).toBeVisible();
  await expectProgressWindowFits(page);
  await page.getByRole('button', { name: '취소' }).click();
  await expect(page.getByRole('heading', { name: '압축하기 중단됨' })).toBeVisible();
});

test('메인 화면 압축하기 진행 카드에 같은 형식의 진행 정보를 보여 준다', async ({ page }) => {
  await setupMain(page, {
    folders: [FOLDER],
    create: { fileCount: 1, totalBytes: BIG_SIZE, delayMs: LONG_DELAY_MS },
  });

  await dropPaths(page, [FOLDER]);
  const dialog = page.getByRole('dialog', { name: 'ZIP으로 압축하기' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '압축하기' }).click();
  await expect(page.getByRole('heading', { name: '압축하기 진행 중' })).toBeVisible();
  await expectProgressDetails(page, '압축하기 진행률', BIG_SIZE);
  await page.getByRole('button', { name: '취소' }).click();
  await expect(page.getByRole('heading', { name: '압축하기 중단됨' })).toBeVisible();
});

test('비밀번호 대기 중에는 진행 시간이 늘지 않는다', async ({ page }) => {
  await openProgressWindow(
    page,
    {
      archives: {
        [ARCHIVE]: {
          entries: [{ path: 'secret.bin', isDir: false, size: 1024 }],
          password: 'secret',
        },
      },
      extract: { [ARCHIVE]: { delayMs: 50 } },
      settings: { completionAction: 'show_completion' },
    },
    'extract_here',
    ARCHIVE,
  );

  const dialog = page.getByRole('dialog', { name: '비밀번호가 필요합니다' });
  await expect(dialog).toBeVisible();
  await expect(page.getByText('진행 시간 00:00')).toBeVisible();
  await page.waitForTimeout(1200);
  await expect(page.getByText('진행 시간 00:00')).toBeVisible();
  await dialog.getByLabel('비밀번호').fill('secret');
  await dialog.getByRole('button', { name: '확인' }).click();
  await expect(page.getByRole('heading', { name: '풀기 완료' })).toBeVisible({ timeout: 10000 });
});
