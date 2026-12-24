import { expect, test, type Page } from '@playwright/test';

const DOWNLOADS = 'C:\\Users\\tester\\Downloads';
const ARCHIVE_A = `${DOWNLOADS}\\첫.zip`;
const ARCHIVE_B = `${DOWNLOADS}\\둘.zip`;
const FOLDER = `${DOWNLOADS}\\parent\\folder`;
const FILE = `${DOWNLOADS}\\parent\\note.txt`;
const PARENT = `${DOWNLOADS}\\parent`;

type LaunchRequestRecord = {
  action: 'open' | 'extract_here' | 'extract_each' | 'create_zip';
  paths: string[];
};

async function setupFake(page: Page, config: unknown) {
  await page.addInitScript((value) => {
    (window as unknown as { __DOLEUN_FAKE__?: unknown }).__DOLEUN_FAKE__ = value;
  }, config);
  await page.goto('/');
  await expect(page.locator('.app')).toBeVisible();
}

async function triggerLaunch(page: Page, request: LaunchRequestRecord) {
  await page.evaluate((value) => {
    (window as unknown as { __DOLEUN_FAKE_LAUNCH__?: (request: unknown) => void })
      .__DOLEUN_FAKE_LAUNCH__?.(value);
  }, request);
}

async function extractRequests(page: Page) {
  return page.evaluate(
    () =>
      (window as unknown as {
        __DOLEUN_FAKE_EXTRACT_REQUESTS__?: {
          archivePath: string;
          destination: string;
          entries: string[] | null;
          password?: string | null;
        }[];
      }).__DOLEUN_FAKE_EXTRACT_REQUESTS__ ?? [],
  );
}

test('설정 화면에서 파일 연결을 끄면 저장되고 다시 열어도 유지된다', async ({ page }) => {
  await setupFake(page, {});
  await page.getByRole('button', { name: '설정' }).click();
  const toggle = page.getByRole('checkbox', {
    name: '지원하는 압축 파일을 Doleun_Zip과 연결',
  });
  await expect(toggle).toBeChecked();

  await toggle.uncheck();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const saved = localStorage.getItem('doleun-zip.settings');
        return saved ? JSON.parse(saved).fileAssociation : null;
      }),
    )
    .toBe(false);

  await page.reload();
  await page.getByRole('button', { name: '설정' }).click();
  await expect(
    page.getByRole('checkbox', { name: '지원하는 압축 파일을 Doleun_Zip과 연결' }),
  ).not.toBeChecked();
});

test('설정 화면에서 Windows 기본 앱 설정을 열 수 있다', async ({ page }) => {
  await setupFake(page, {});
  await page.getByRole('button', { name: '설정' }).click();
  await page.getByRole('button', { name: 'Windows 기본 앱 설정 열기' }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __DOLEUN_FAKE_DEFAULT_APPS_OPENED__?: boolean })
            .__DOLEUN_FAKE_DEFAULT_APPS_OPENED__,
      ),
    )
    .toBe(true);
});

test('기본 앱이 아니면 상단 배너를 누르고 연결 앱 선택 창을 연다', async ({ page }) => {
  await setupFake(page, { unassociatedExtension: 'zip' });
  const banner = page.getByRole('button', {
    name: '이 .zip 파일을 열 기본 앱이 Doleun_Zip으로 설정되어 있지 않습니다. 연결하시겠습니까?',
  });
  await expect(banner).toBeVisible();
  await banner.click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __DOLEUN_FAKE_OPEN_WITH__?: string })
            .__DOLEUN_FAKE_OPEN_WITH__,
      ),
    )
    .toBe('zip');
  await expect(banner).toHaveCount(0);
});

test('여기에 풀기 중 이름 충돌이 여러 번 나도 선택을 이어 간다', async ({ page }) => {
  await setupFake(page, {
    launch: [{ action: 'extract_here', paths: [ARCHIVE_A] }],
    archives: {
      [ARCHIVE_A]: {
        entries: [
          { path: '001.png', isDir: false, size: 10 },
          { path: '002.png', isDir: false, size: 10 },
        ],
      },
    },
    extract: { [ARCHIVE_A]: { conflicts: ['001.png', '002.png'] } },
  });

  const conflict = page.getByRole('dialog', { name: '같은 이름의 파일이 있습니다' });
  await expect(conflict).toBeVisible();
  await conflict.getByRole('button', { name: '덮어쓰기' }).click();
  await expect(conflict).toBeVisible();
  await conflict.getByRole('button', { name: '덮어쓰기' }).click();
  await expect(page.getByRole('heading', { name: '풀기 완료' })).toBeVisible();
  await expect(page.getByText('2개 항목을 풀었습니다.')).toBeVisible();
});

test('여러 압축 파일 풀기에서 모두 적용을 고르면 다음 파일 충돌도 묻지 않는다', async ({
  page,
}) => {
  await setupFake(page, {
    launch: [{ action: 'extract_each', paths: [ARCHIVE_A, ARCHIVE_B] }],
    archives: {
      [ARCHIVE_A]: { entries: [{ path: '001.png', isDir: false, size: 10 }] },
      [ARCHIVE_B]: { entries: [{ path: '002.png', isDir: false, size: 10 }] },
    },
    extract: {
      [ARCHIVE_A]: { conflicts: ['001.png'] },
      [ARCHIVE_B]: { conflicts: ['002.png'] },
    },
  });

  const conflict = page.getByRole('dialog', { name: '같은 이름의 파일이 있습니다' });
  await expect(conflict).toBeVisible();
  const applyAll = conflict.getByRole('checkbox', { name: '모두 적용' });
  await expect(applyAll).toBeVisible();
  await applyAll.check();
  await conflict.getByRole('button', { name: '덮어쓰기' }).click();

  await expect(page.getByRole('heading', { name: '파일명 폴더에 풀기 완료' })).toBeVisible();
  await expect(conflict).toHaveCount(0);
  const results = page.getByRole('list', { name: '파일명 폴더에 풀기 항목' });
  await expect(results.getByText('완료: 1개 항목')).toHaveCount(2);

  const decisions = await page.evaluate(
    () =>
      (window as unknown as {
        __DOLEUN_FAKE_CONFLICT_DECISIONS__?: {
          file: string;
          resolution: { action: string; applyAll: boolean };
        }[];
      }).__DOLEUN_FAKE_CONFLICT_DECISIONS__ ?? [],
  );
  expect(decisions).toHaveLength(2);
  expect(
    decisions.every(
      (decision) => decision.resolution.action === 'overwrite' && decision.resolution.applyAll,
    ),
  ).toBe(true);
});

test('파일명 폴더에 풀기 중 이름 충돌이 여러 번 나도 선택을 이어 간다', async ({ page }) => {
  await setupFake(page, {
    launch: [{ action: 'extract_each', paths: [ARCHIVE_A] }],
    archives: {
      [ARCHIVE_A]: {
        entries: [
          { path: '001.png', isDir: false, size: 10 },
          { path: '002.png', isDir: false, size: 10 },
        ],
      },
    },
    extract: { [ARCHIVE_A]: { conflicts: ['001.png', '002.png'] } },
  });

  const conflict = page.getByRole('dialog', { name: '같은 이름의 파일이 있습니다' });
  await expect(conflict).toBeVisible();
  await conflict.getByRole('button', { name: '덮어쓰기' }).click();
  await expect(conflict).toBeVisible();
  await conflict.getByRole('button', { name: '덮어쓰기' }).click();
  await expect(page.getByRole('heading', { name: '파일명 폴더에 풀기 완료' })).toBeVisible();
  await expect(page.getByText('완료: 2개 항목')).toBeVisible();
});

test('실행 인자로 받은 압축 파일을 열고 이미 연 창에서 다음 파일로 바꾼다', async ({ page }) => {
  await setupFake(page, {
    launch: [{ action: 'open', paths: [ARCHIVE_A] }],
    archives: {
      [ARCHIVE_A]: { entries: [{ path: 'first.txt', isDir: false, size: 5 }] },
      [ARCHIVE_B]: { entries: [{ path: 'second.txt', isDir: false, size: 5 }] },
    },
  });

  await expect(page.getByRole('heading', { name: '첫.zip' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'first.txt' })).toBeVisible();

  await triggerLaunch(page, { action: 'open', paths: [ARCHIVE_B] });
  await expect(page.getByRole('heading', { name: '둘.zip' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'second.txt' })).toBeVisible();
});

test('여기에 풀기 실행 인자는 압축 파일이 있는 폴더에 푼다', async ({ page }) => {
  await setupFake(page, {
    launch: [{ action: 'extract_here', paths: [ARCHIVE_A] }],
    archives: {
      [ARCHIVE_A]: {
        entries: [{ path: '001.png', isDir: false, size: 10 }],
      },
    },
  });

  await expect(page.getByRole('heading', { name: '풀기 완료' })).toBeVisible();
  await expect(page.getByText(`위치: ${DOWNLOADS}`)).toBeVisible();
  const requests = await extractRequests(page);
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    archivePath: ARCHIVE_A,
    destination: DOWNLOADS,
    entries: null,
  });
});

test('파일명 폴더에 풀기 실행 인자는 파일명 폴더에 푼다', async ({ page }) => {
  await setupFake(page, {
    launch: [{ action: 'extract_each', paths: [ARCHIVE_A] }],
    archives: {
      [ARCHIVE_A]: {
        entries: [{ path: '001.png', isDir: false, size: 10 }],
      },
    },
  });

  await expect(page.getByRole('heading', { name: '파일명 폴더에 풀기 완료' })).toBeVisible();
  const results = page.getByRole('list', { name: '파일명 폴더에 풀기 항목' });
  await expect(results.getByText('첫.zip')).toBeVisible();
  await expect(results.getByText('완료: 1개 항목')).toBeVisible();
  const requests = await extractRequests(page);
  expect(requests[0]).toMatchObject({
    archivePath: ARCHIVE_A,
    destination: `${DOWNLOADS}\\첫`,
  });
});

test('파일명 폴더에 풀기는 여러 요청을 모아 차례로 풀고 결과를 보여 준다', async ({ page }) => {
  await setupFake(page, {
    archives: {
      [ARCHIVE_A]: { entries: [{ path: '001.png', isDir: false, size: 10 }] },
      [ARCHIVE_B]: { entries: [{ path: '002.png', isDir: false, size: 10 }] },
    },
  });

  await triggerLaunch(page, { action: 'extract_each', paths: [ARCHIVE_A] });
  await triggerLaunch(page, { action: 'extract_each', paths: [ARCHIVE_B] });

  await expect(page.getByRole('heading', { name: '파일명 폴더에 풀기 완료' })).toBeVisible();
  const results = page.getByRole('list', { name: '파일명 폴더에 풀기 항목' });
  await expect(results.getByText('첫.zip')).toBeVisible();
  await expect(results.getByText('둘.zip')).toBeVisible();
  await expect(results.getByText('완료: 1개 항목')).toHaveCount(2);

  const requests = await extractRequests(page);
  expect(requests.map((request) => request.destination)).toEqual([
    `${DOWNLOADS}\\첫`,
    `${DOWNLOADS}\\둘`,
  ]);
});

test('파일명 폴더에 풀기 진행 중에 진행률을 보여 주고 취소할 수 있다', async ({ page }) => {
  await setupFake(page, {
    launch: [{ action: 'extract_each', paths: [ARCHIVE_A] }],
    archives: {
      [ARCHIVE_A]: {
        entries: [
          { path: '001.png', isDir: false, size: 10 },
          { path: '002.png', isDir: false, size: 10 },
        ],
      },
    },
    extract: { [ARCHIVE_A]: { delayMs: 300 } },
  });

  await expect(page.getByRole('heading', { name: '파일명 폴더에 풀기 중' })).toBeVisible();
  await expect(page.getByRole('progressbar', { name: '파일명 폴더에 풀기 진행률' })).toBeVisible();
  await page.getByRole('button', { name: '취소' }).click();

  await expect(page.getByRole('heading', { name: '파일명 폴더에 풀기 결과' })).toBeVisible();
  await expect(page.getByText('취소됨')).toBeVisible();
});

test('파일명 폴더에 풀기 중 비밀번호가 틀리면 다시 입력받고 맞으면 푼다', async ({ page }) => {
  await setupFake(page, {
    launch: [{ action: 'extract_each', paths: [ARCHIVE_A] }],
    archives: {
      [ARCHIVE_A]: {
        entries: [{ path: '001.png', isDir: false, size: 10 }],
        password: 'secret',
      },
    },
  });

  const dialog = page.getByRole('dialog', { name: '비밀번호가 필요합니다' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('비밀번호').fill('wrong');
  await dialog.getByRole('button', { name: '확인' }).click();
  await expect(dialog.getByRole('alert')).toHaveText(
    '비밀번호가 올바르지 않습니다. 다시 입력해 주세요.',
  );
  await dialog.getByLabel('비밀번호').fill('secret');
  await dialog.getByRole('button', { name: '확인' }).click();

  await expect(page.getByRole('heading', { name: '파일명 폴더에 풀기 완료' })).toBeVisible();
  await expect(page.getByText('완료: 1개 항목')).toBeVisible();
});

test('파일명 폴더에 풀기 요청이 앞 결과 뒤에 늦게 와도 결과를 합쳐 보여 준다', async ({ page }) => {
  await setupFake(page, {
    archives: {
      [ARCHIVE_A]: { entries: [{ path: '001.png', isDir: false, size: 10 }] },
      [ARCHIVE_B]: { entries: [{ path: '002.png', isDir: false, size: 10 }] },
    },
  });

  await triggerLaunch(page, { action: 'extract_each', paths: [ARCHIVE_A] });
  await expect(page.getByRole('heading', { name: '파일명 폴더에 풀기 완료' })).toBeVisible();

  await triggerLaunch(page, { action: 'extract_each', paths: [ARCHIVE_B] });
  await expect(page.getByRole('heading', { name: '파일명 폴더에 풀기 완료' })).toBeVisible();
  const results = page.getByRole('list', { name: '파일명 폴더에 풀기 항목' });
  await expect(results.getByText('첫.zip')).toBeVisible();
  await expect(results.getByText('둘.zip')).toBeVisible();
  await expect(results.getByText('완료: 1개 항목')).toHaveCount(2);
});

test('파일명 폴더에 풀기 중 한 파일이 실패해도 나머지를 풀고 실패한 파일을 구분해 안내한다', async ({
  page,
}) => {
  await setupFake(page, {
    launch: [{ action: 'extract_each', paths: [ARCHIVE_A, ARCHIVE_B] }],
    archives: {
      [ARCHIVE_A]: { entries: [{ path: '001.png', isDir: false, size: 10 }] },
      [ARCHIVE_B]: {
        error: {
          code: 'corrupt_archive',
          message: '손상되었거나 지원하는 압축 형식이 아닙니다.',
        },
      },
    },
  });

  await expect(page.getByRole('heading', { name: '파일명 폴더에 풀기 결과' })).toBeVisible();
  const results = page.getByRole('list', { name: '파일명 폴더에 풀기 항목' });
  await expect(results.getByText('완료: 1개 항목')).toBeVisible();
  await expect(
    results.getByText('실패: 손상되었거나 지원하는 압축 형식이 아닙니다.'),
  ).toBeVisible();
  const requests = await extractRequests(page);
  expect(requests).toHaveLength(2);
});

test('ZIP으로 압축하기 실행 인자는 여러 요청을 모아 확인 창을 열고 ZIP을 만든다', async ({
  page,
}) => {
  await setupFake(page, {
    folders: [FOLDER],
    files: [FILE],
    create: { fileCount: 2, delayMs: 10 },
  });

  await triggerLaunch(page, { action: 'create_zip', paths: [FILE] });
  await triggerLaunch(page, { action: 'create_zip', paths: [FOLDER] });

  const dialog = page.getByRole('dialog', { name: 'ZIP으로 압축하기' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('압축 파일 이름')).toHaveValue('parent.zip');
  await expect(dialog.getByText(`저장 위치: ${PARENT}`)).toBeVisible();
  await dialog.getByLabel('비밀번호 (선택)').fill('secret');
  await dialog.getByLabel('비밀번호 확인').fill('secret');
  await dialog.getByRole('button', { name: '압축하기' }).click();

  await expect(page.getByRole('heading', { name: '압축하기 완료' })).toBeVisible();
  await expect(page.getByText(`위치: ${PARENT}\\parent.zip`)).toBeVisible();
  const requests = await page.evaluate(
    () =>
      (window as unknown as {
        __DOLEUN_FAKE_CREATE_REQUESTS__?: {
          outputPath: string;
          sources: string[];
          password?: string | null;
        }[];
      }).__DOLEUN_FAKE_CREATE_REQUESTS__ ?? [],
  );
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    outputPath: `${PARENT}\\parent.zip`,
    password: 'secret',
  });
  expect([...requests[0].sources].sort()).toEqual([FILE, FOLDER].sort());
});
