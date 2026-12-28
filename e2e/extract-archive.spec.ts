import { expect, test, type Page } from '@playwright/test';

const ARCHIVE_PATH = 'C:\\Users\\tester\\Downloads\\만화.zip';
const DEFAULT_DESTINATION = 'C:\\Users\\tester\\Downloads\\만화';

const entries = [
  { path: 'readme.md', isDir: false, size: 12 },
  { path: 'folder/001.jpg', isDir: false, size: 100 },
  { path: 'folder/002.jpg', isDir: false, size: 200 },
  { path: 'other.txt', isDir: false, size: 50 },
];

type ExtractRequestRecord = { destination: string; entries: string[] | null };
type ConflictDecisionRecord = {
  file: string;
  resolution: { action: string; applyAll: boolean };
};

async function setupFake(page: Page, config: unknown) {
  await page.addInitScript((value) => {
    (window as unknown as { __DOLEUN_FAKE__?: unknown }).__DOLEUN_FAKE__ = value;
  }, config);
  await page.goto('/');
}

async function extractRequests(page: Page): Promise<ExtractRequestRecord[]> {
  return page.evaluate(
    () =>
      (window as unknown as { __DOLEUN_FAKE_EXTRACT_REQUESTS__?: ExtractRequestRecord[] })
        .__DOLEUN_FAKE_EXTRACT_REQUESTS__ ?? [],
  );
}

async function conflictDecisions(page: Page): Promise<ConflictDecisionRecord[]> {
  return page.evaluate(
    () =>
      (window as unknown as { __DOLEUN_FAKE_CONFLICT_DECISIONS__?: ConflictDecisionRecord[] })
        .__DOLEUN_FAKE_CONFLICT_DECISIONS__ ?? [],
  );
}

async function openArchive(page: Page, extract?: unknown) {
  await setupFake(page, {
    pick: ARCHIVE_PATH,
    archives: { [ARCHIVE_PATH]: { entries } },
    extract: extract ? { [ARCHIVE_PATH]: extract } : undefined,
  });
  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await expect(page.getByRole('heading', { name: '만화.zip' })).toBeVisible();
}

test('전체 풀기 shows a completion screen, opens the folder, and uses the file-name folder', async ({ page }) => {
  await openArchive(page);

  await page.getByRole('button', { name: '전체 풀기' }).click();

  await expect(page.getByRole('heading', { name: '풀기 완료' })).toBeVisible();
  await expect(page.getByText('4개 항목을 풀었습니다.')).toBeVisible();
  await expect(page.getByText(`위치: ${DEFAULT_DESTINATION}`)).toBeVisible();

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  await page.getByRole('button', { name: '폴더 열기' }).click();
  const revealed = await page.evaluate(
    () => (window as unknown as { __DOLEUN_FAKE_REVEALED__?: string[] }).__DOLEUN_FAKE_REVEALED__,
  );
  expect(revealed).toEqual([DEFAULT_DESTINATION]);

  const requests = await extractRequests(page);
  expect(requests).toHaveLength(1);
  expect(requests[0].destination).toBe(DEFAULT_DESTINATION);
  expect(requests[0].entries).toBeNull();
});

test('선택 항목 풀기 extracts only the checked entries', async ({ page }) => {
  await openArchive(page);

  await page.getByRole('button', { name: 'folder' }).dblclick();
  await page.getByRole('checkbox', { name: '001.jpg 선택' }).check();
  await page.getByRole('button', { name: '선택 항목 풀기' }).click();

  await expect(page.getByRole('heading', { name: '풀기 완료' })).toBeVisible();
  await expect(page.getByText('1개 항목을 풀었습니다.')).toBeVisible();

  const requests = await extractRequests(page);
  expect(requests[0]).toMatchObject({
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
  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await expect(page.getByRole('heading', { name: '만화.zip' })).toBeVisible();

  await page.getByRole('checkbox', { name: 'readme.md 선택' }).check();
  await page.getByRole('button', { name: '다른 폴더에 풀기' }).click();

  await expect(page.getByRole('heading', { name: '풀기 완료' })).toBeVisible();
  await expect(page.getByText(`위치: ${chosen}`)).toBeVisible();

  const requests = await extractRequests(page);
  expect(requests[0]).toMatchObject({ destination: chosen, entries: null });
});

test('shows progress and keeps already extracted files when cancelled', async ({ page }) => {
  await openArchive(page, { delayMs: 700 });

  await page.getByRole('button', { name: '전체 풀기' }).click();

  const progressbar = page.getByRole('progressbar', { name: '풀기 진행률' });
  await expect(progressbar).toBeVisible();
  await expect(progressbar).toHaveAttribute('aria-valuemax', '362');
  await expect(page.getByText(/진행 시간 \d{2}:\d{2}/)).toBeVisible();
  await expect(page.getByText(/처리 속도 .+\/초/)).toBeVisible();
  await expect
    .poll(async () => Number(await progressbar.getAttribute('aria-valuenow')), {
      intervals: [20],
    })
    .toBeGreaterThanOrEqual(12);

  await page.getByRole('button', { name: '취소' }).click();

  await expect(page.getByRole('heading', { name: '풀기 중단됨' })).toBeVisible();
  await expect(page.getByText('중단됨: 이미 1개 풀림')).toBeVisible();
  await expect(page.getByRole('button', { name: '폴더 열기' })).toBeVisible();
});

test('충돌 대화상자에서 모두 적용을 고르면 남은 충돌에 같은 선택이 적용된다', async ({ page }) => {
  await openArchive(page, { conflicts: ['readme.md', 'other.txt'] });

  await page.getByRole('button', { name: '전체 풀기' }).click();

  const dialog = page.getByRole('dialog', { name: '같은 이름의 파일이 있습니다' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('readme.md')).toBeVisible();
  await expect(dialog.getByText('남은 충돌 1개')).toBeVisible();

  await dialog.getByRole('checkbox', { name: '모두 적용' }).check();
  await dialog.getByRole('button', { name: '덮어쓰기' }).click();

  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '풀기 완료' })).toBeVisible();
  await expect(page.getByText('4개 항목을 풀었습니다.')).toBeVisible();

  const decisions = await conflictDecisions(page);
  expect(decisions).toHaveLength(1);
  expect(decisions[0]).toMatchObject({
    file: 'readme.md',
    resolution: { action: 'overwrite', applyAll: true },
  });
});

test('충돌 대화상자에서 충돌마다 건너뛰기와 이름 바꿔 저장을 고를 수 있다', async ({ page }) => {
  await openArchive(page, { conflicts: ['readme.md', 'folder/001.jpg'] });

  await page.getByRole('button', { name: '전체 풀기' }).click();

  const dialog = page.getByRole('dialog', { name: '같은 이름의 파일이 있습니다' });
  await expect(dialog.getByText('readme.md')).toBeVisible();
  await dialog.getByRole('button', { name: '건너뛰기' }).click();

  await expect(dialog.getByText('folder/001.jpg')).toBeVisible();
  await dialog.getByRole('button', { name: '이름 바꿔 저장' }).click();

  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '풀기 완료' })).toBeVisible();
  await expect(page.getByText('3개 항목을 풀었습니다.')).toBeVisible();

  const decisions = await conflictDecisions(page);
  expect(decisions).toHaveLength(2);
  expect(decisions[0]).toMatchObject({
    file: 'readme.md',
    resolution: { action: 'skip', applyAll: false },
  });
  expect(decisions[1]).toMatchObject({
    file: 'folder/001.jpg',
    resolution: { action: 'rename', applyAll: false },
  });
});

test('shows partial summary and error when extraction fails midway', async ({ page }) => {
  await openArchive(page, {
    failAfter: 1,
    failure: { code: 'corrupt_archive', message: '손상되었거나 지원하는 압축 형식이 아닙니다.' },
  });

  await page.getByRole('button', { name: '전체 풀기' }).click();

  await expect(page.getByRole('heading', { name: '풀기 중단됨' })).toBeVisible();
  await expect(page.getByText('중단됨: 이미 1개 풀림')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveText('손상되었거나 지원하는 압축 형식이 아닙니다.');
  await expect(page.getByRole('button', { name: '폴더 열기' })).toBeVisible();
});
