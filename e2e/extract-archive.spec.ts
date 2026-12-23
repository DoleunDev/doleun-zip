import { expect, test, type Page } from '@playwright/test';

const ARCHIVE_PATH = 'C:\\Users\\tester\\Downloads\\만화.zip';
const DEFAULT_DESTINATION = 'C:\\Users\\tester\\Downloads\\만화';

const entries = [
  { path: 'readme.md', isDir: false, size: 12 },
  { path: 'folder/001.jpg', isDir: false, size: 100 },
  { path: 'folder/002.jpg', isDir: false, size: 200 },
  { path: 'other.txt', isDir: false, size: 50 },
];

async function setupFake(page: Page, config: unknown) {
  await page.addInitScript((value) => {
    (window as unknown as { __DOLEUN_FAKE__?: unknown }).__DOLEUN_FAKE__ = value;
  }, config);
  await page.goto('/');
}

async function openArchive(page: Page, extract?: unknown) {
  await setupFake(page, {
    pick: ARCHIVE_PATH,
    archives: { [ARCHIVE_PATH]: { entries } },
    extract: extract ? { [ARCHIVE_PATH]: extract } : undefined,
  });
  await page.getByRole('button', { name: 'ZIP 열기' }).click();
  await expect(page.getByRole('heading', { name: '만화.zip' })).toBeVisible();
}

test('전체 풀기 shows a completion screen, opens the folder, and uses the file-name folder', async ({ page }) => {
  await openArchive(page);

  await page.getByRole('button', { name: '전체 풀기' }).click();

  await expect(page.getByRole('heading', { name: '풀기 완료' })).toBeVisible();
  await expect(page.getByText('4개 항목을 풀었습니다.')).toBeVisible();
  await expect(page.getByText(`위치: ${DEFAULT_DESTINATION}`)).toBeVisible();

  await page.getByRole('button', { name: '폴더 열기' }).click();
  const revealed = await page.evaluate(
    () => (window as unknown as { __DOLEUN_FAKE_REVEALED__?: string[] }).__DOLEUN_FAKE_REVEALED__,
  );
  expect(revealed).toEqual([DEFAULT_DESTINATION]);

  const requests = await page.evaluate(
    () =>
      (
        window as unknown as {
          __DOLEUN_FAKE_EXTRACT_REQUESTS__?: Array<{ destination: string; entries: string[] | null }>;
        }
      ).__DOLEUN_FAKE_EXTRACT_REQUESTS__,
  );
  expect(requests).toHaveLength(1);
  expect(requests?.[0].destination).toBe(DEFAULT_DESTINATION);
  expect(requests?.[0].entries).toBeNull();
});

test('선택 항목 풀기 extracts only the checked entries', async ({ page }) => {
  await openArchive(page);

  await page.getByRole('button', { name: 'folder' }).dblclick();
  await page.getByRole('checkbox', { name: '001.jpg 선택' }).check();
  await page.getByRole('button', { name: '선택 항목 풀기' }).click();

  await expect(page.getByRole('heading', { name: '풀기 완료' })).toBeVisible();
  await expect(page.getByText('1개 항목을 풀었습니다.')).toBeVisible();

  const requests = await page.evaluate(
    () =>
      (
        window as unknown as {
          __DOLEUN_FAKE_EXTRACT_REQUESTS__?: Array<{ destination: string; entries: string[] | null }>;
        }
      ).__DOLEUN_FAKE_EXTRACT_REQUESTS__,
  );
  expect(requests?.[0]).toMatchObject({
    destination: DEFAULT_DESTINATION,
    entries: ['folder/001.jpg'],
  });
});

test('다른 폴더에 풀기 extracts into the folder chosen by the user', async ({ page }) => {
  const chosen = 'D:\\Extracted\\만화';
  await setupFake(page, {
    pick: ARCHIVE_PATH,
    pickFolder: chosen,
    archives: { [ARCHIVE_PATH]: { entries } },
  });
  await page.getByRole('button', { name: 'ZIP 열기' }).click();
  await expect(page.getByRole('heading', { name: '만화.zip' })).toBeVisible();

  await page.getByRole('button', { name: '다른 폴더에 풀기' }).click();

  await expect(page.getByRole('heading', { name: '풀기 완료' })).toBeVisible();
  await expect(page.getByText(`위치: ${chosen}`)).toBeVisible();

  const requests = await page.evaluate(
    () =>
      (
        window as unknown as {
          __DOLEUN_FAKE_EXTRACT_REQUESTS__?: Array<{ destination: string; entries: string[] | null }>;
        }
      ).__DOLEUN_FAKE_EXTRACT_REQUESTS__,
  );
  expect(requests?.[0]).toMatchObject({ destination: chosen, entries: null });
});

test('shows progress and keeps already extracted files when cancelled', async ({ page }) => {
  await openArchive(page, { delayMs: 700 });

  await page.getByRole('button', { name: '전체 풀기' }).click();

  const progressbar = page.getByRole('progressbar', { name: '풀기 진행률' });
  await expect(progressbar).toBeVisible();
  await expect(page.getByText('1 / 4')).toBeVisible();

  await page.getByRole('button', { name: '취소' }).click();

  await expect(page.getByRole('heading', { name: '풀기 중단됨' })).toBeVisible();
  await expect(page.getByText('중단됨: 이미 1개 풀림')).toBeVisible();
  await expect(page.getByRole('button', { name: '폴더 열기' })).toBeVisible();
});

test('stops safely and explains when a target name already exists', async ({ page }) => {
  await openArchive(page, {
    startError: {
      code: 'name_conflict',
      message: '같은 이름의 파일이 이미 있어 풀기를 중단했습니다.',
    },
  });

  await page.getByRole('button', { name: '전체 풀기' }).click();

  await expect(page.getByRole('alert')).toHaveText('같은 이름의 파일이 이미 있어 풀기를 중단했습니다.');
  await expect(page.getByRole('heading', { name: '만화.zip' })).toBeVisible();
  await expect(page.getByRole('button', { name: '전체 풀기' })).toBeVisible();
});

test('shows partial summary and error when extraction fails midway', async ({ page }) => {
  await openArchive(page, {
    failAfter: 1,
    failure: { code: 'corrupt_archive', message: '손상되었거나 ZIP 파일이 아닙니다.' },
  });

  await page.getByRole('button', { name: '전체 풀기' }).click();

  await expect(page.getByRole('heading', { name: '풀기 중단됨' })).toBeVisible();
  await expect(page.getByText('중단됨: 이미 1개 풀림')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveText('손상되었거나 ZIP 파일이 아닙니다.');
  await expect(page.getByRole('button', { name: '폴더 열기' })).toBeVisible();
});
