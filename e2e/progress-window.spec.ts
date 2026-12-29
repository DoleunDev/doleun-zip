import { expect, test, type Page } from '@playwright/test';

const DOWNLOADS = 'C:\\Users\\tester\\Downloads';
const ARCHIVE_A = `${DOWNLOADS}\\첫.zip`;
const ARCHIVE_B = `${DOWNLOADS}\\둘.zip`;
const ARCHIVE_C = `${DOWNLOADS}\\셋.zip`;
const FOLDER = `${DOWNLOADS}\\만화`;
const ZIP_OUTPUT = `${DOWNLOADS}\\만화.zip`;

type ProgressAction = 'extract_here' | 'extract_each' | 'create_zip';

async function openProgressWindow(
  page: Page,
  config: unknown,
  action: ProgressAction,
  path: string,
) {
  await page.addInitScript((value) => {
    (window as unknown as { __DOLEUN_FAKE__?: unknown }).__DOLEUN_FAKE__ = value;
  }, config);
  const params = new URLSearchParams({ progress: action, path });
  await page.goto(`/?${params.toString()}`);
}

function fakeFlag(page: Page, name: string) {
  return page.evaluate((key) => {
    return (window as unknown as Record<string, unknown>)[key];
  }, name);
}

async function expectProgressDialogFits(page: Page) {
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const overflow = await dialog.evaluate(
    (element) => element.scrollHeight - element.clientHeight,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test('진행 중 상태를 보여 주고 완료 화면은 닫기 전까지 유지된다', async ({ page }) => {
  await openProgressWindow(
    page,
    {
      archives: {
        [ARCHIVE_A]: {
          entries: [
            { path: '001.png', isDir: false, size: 10 },
            { path: '002.png', isDir: false, size: 10 },
          ],
        },
      },
      extract: { [ARCHIVE_A]: { delayMs: 1500 } },
      settings: { completionAction: 'show_completion' },
    },
    'extract_here',
    ARCHIVE_A,
  );

  await expect(page.getByRole('heading', { name: '풀기 진행 중' })).toBeVisible();
  const progressbar = page.getByRole('progressbar', { name: '풀기 진행률' });
  await expect(progressbar).toBeVisible();
  await expect(progressbar).toHaveAttribute('aria-valuemax', '20');
  await expect(page.getByRole('button', { name: '취소' })).toBeVisible();
  await expect(page.getByText('001.png')).toBeVisible();

  await expect(page.getByRole('heading', { name: '풀기 완료' })).toBeVisible({ timeout: 10000 });
  await expect(page.getByText('2개 항목을 풀었습니다.')).toBeVisible();
  await expect(page.getByText(`위치: ${DOWNLOADS}`)).toBeVisible();
  expect(await fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBeUndefined();

  await page.getByRole('button', { name: '닫기' }).click();
  await expect.poll(() => fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBe(true);
});

test('파일명 폴더에 풀기는 파일명 폴더에 풀고 위치를 보여 준다', async ({ page }) => {
  await openProgressWindow(
    page,
    {
      archives: {
        [ARCHIVE_A]: { entries: [{ path: '001.png', isDir: false, size: 10 }] },
      },
      extract: { [ARCHIVE_A]: { delayMs: 10 } },
    },
    'extract_each',
    ARCHIVE_A,
  );

  await expect(page.getByRole('heading', { name: '파일명 폴더에 풀기 완료' })).toBeVisible();
  await expect(page.getByText(`위치: ${DOWNLOADS}\\첫`)).toBeVisible();
  const requests = await page.evaluate(
    () =>
      (window as unknown as {
        __DOLEUN_FAKE_EXTRACT_REQUESTS__?: { destination: string }[];
      }).__DOLEUN_FAKE_EXTRACT_REQUESTS__ ?? [],
  );
  expect(requests[0]?.destination).toBe(`${DOWNLOADS}\\첫`);
});

test('폴더 자동 열기이면 진행 창을 닫고 풀어 낸 폴더를 연다', async ({ page }) => {
  await openProgressWindow(
    page,
    {
      archives: {
        [ARCHIVE_A]: { entries: [{ path: '001.png', isDir: false, size: 10 }] },
      },
      extract: { [ARCHIVE_A]: { delayMs: 10 } },
      settings: { completionAction: 'open_folder' },
    },
    'extract_here',
    ARCHIVE_A,
  );

  await expect.poll(() => fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBe(true);
  await expect
    .poll(() => fakeFlag(page, '__DOLEUN_FAKE_REVEALED__'))
    .toEqual([DOWNLOADS]);
});

test('조용히 닫기이면 진행 창만 닫는다', async ({ page }) => {
  await openProgressWindow(
    page,
    {
      archives: {
        [ARCHIVE_A]: { entries: [{ path: '001.png', isDir: false, size: 10 }] },
      },
      extract: { [ARCHIVE_A]: { delayMs: 10 } },
      settings: { completionAction: 'close_silently' },
    },
    'extract_here',
    ARCHIVE_A,
  );

  await expect.poll(() => fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBe(true);
  expect(await fakeFlag(page, '__DOLEUN_FAKE_REVEALED__')).toBeUndefined();
});

test('오류가 나면 한국어 오류를 창에 남기고 확인 후 닫는다', async ({ page }) => {
  await openProgressWindow(
    page,
    {
      archives: {
        [ARCHIVE_A]: { entries: [{ path: '001.png', isDir: false, size: 10 }] },
      },
      extract: {
        [ARCHIVE_A]: {
          startError: {
            code: 'corrupt_archive',
            message: '손상되었거나 지원하는 압축 형식이 아닙니다.',
          },
        },
      },
    },
    'extract_here',
    ARCHIVE_A,
  );

  await expect(page.getByRole('heading', { name: '풀기 중단됨' })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveText(
    '손상되었거나 지원하는 압축 형식이 아닙니다.',
  );
  expect(await fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBeUndefined();
  await page.getByRole('button', { name: '닫기' }).click();
  await expect.poll(() => fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBe(true);
});

test('취소 버튼은 이미 풀린 파일을 남기고 중단 결과를 보여 준다', async ({ page }) => {
  await openProgressWindow(
    page,
    {
      archives: {
        [ARCHIVE_A]: {
          entries: [
            { path: '001.png', isDir: false, size: 10 },
            { path: '002.png', isDir: false, size: 10 },
            { path: '003.png', isDir: false, size: 10 },
          ],
        },
      },
      extract: { [ARCHIVE_A]: { delayMs: 800 } },
    },
    'extract_here',
    ARCHIVE_A,
  );

  const progressbar = page.getByRole('progressbar', { name: '풀기 진행률' });
  await expect
    .poll(async () => Number(await progressbar.getAttribute('aria-valuenow')), {
      intervals: [20],
      // 가짜 진행은 10ms 타이머를 여러 번 거쳐 병렬 실행 부하에서 5초를 넘길 수 있다.
      timeout: 15000,
    })
    .toBeGreaterThanOrEqual(10);
  await page.getByRole('button', { name: '취소' }).click();
  await expect(page.getByRole('heading', { name: '풀기 중단됨' })).toBeVisible();
  await expect(page.getByText('중단됨: 이미 1개 풀림')).toBeVisible();
});

test('Esc는 진행 중인 작업을 취소하고 창을 닫는다', async ({ page }) => {
  await openProgressWindow(
    page,
    {
      archives: {
        [ARCHIVE_A]: {
          entries: [
            { path: '001.png', isDir: false, size: 10 },
            { path: '002.png', isDir: false, size: 10 },
          ],
        },
      },
      extract: { [ARCHIVE_A]: { delayMs: 600 } },
    },
    'extract_here',
    ARCHIVE_A,
  );

  await expect(page.getByRole('heading', { name: '풀기 진행 중' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect.poll(() => fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBe(true);
  await expect
    .poll(() => fakeFlag(page, '__DOLEUN_FAKE_CANCELLED__'))
    .toHaveLength(1);
});

test('진행 창 안에서 비밀번호가 틀리면 다시 입력받는다', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 180 });
  await openProgressWindow(
    page,
    {
      archives: {
        [ARCHIVE_A]: {
          entries: [{ path: '001.png', isDir: false, size: 10 }],
          password: 'secret',
        },
      },
      extract: { [ARCHIVE_A]: { delayMs: 10 } },
    },
    'extract_here',
    ARCHIVE_A,
  );

  const dialog = page.getByRole('dialog', { name: '비밀번호가 필요합니다' });
  await expectProgressDialogFits(page);
  await dialog.getByLabel('비밀번호').fill('wrong');
  await dialog.getByRole('button', { name: '확인' }).click();
  await expect(dialog.getByRole('alert')).toHaveText(
    '비밀번호가 올바르지 않습니다. 다시 입력해 주세요.',
  );
  await expectProgressDialogFits(page);
  await dialog.getByLabel('비밀번호').fill('secret');
  await dialog.getByRole('button', { name: '확인' }).click();
  await expect(page.getByRole('heading', { name: '풀기 완료' })).toBeVisible();
});

test('진행 창 요청을 읽지 못하면 오류를 남기고 닫을 수 있다', async ({ page }) => {
  await page.addInitScript((value) => {
    (window as unknown as { __DOLEUN_FAKE__?: unknown }).__DOLEUN_FAKE__ = value;
  }, {});
  await page.goto('/?progress=extract_here');

  await expect(page.getByRole('heading', { name: '풀기 중단됨' })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveText('진행 창 요청을 읽지 못했습니다.');
  await page.getByRole('button', { name: '닫기' }).click();
  await expect.poll(() => fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBe(true);
});

test('진행 창 안에서 이름 충돌을 해결한다', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 180 });
  await openProgressWindow(
    page,
    {
      archives: {
        [ARCHIVE_A]: {
          entries: [
            { path: '001.png', isDir: false, size: 10 },
            { path: '002.png', isDir: false, size: 10 },
          ],
        },
      },
      extract: { [ARCHIVE_A]: { conflicts: ['001.png', '002.png'], delayMs: 10 } },
    },
    'extract_here',
    ARCHIVE_A,
  );

  const conflict = page.getByRole('dialog', { name: '같은 이름의 파일이 있습니다' });
  await expectProgressDialogFits(page);
  await conflict.getByRole('button', { name: '덮어쓰기' }).click();
  await expectProgressDialogFits(page);
  await conflict.getByRole('button', { name: '덮어쓰기' }).click();
  await expect(page.getByRole('heading', { name: '풀기 완료' })).toBeVisible();
  await expect(page.getByText('2개 항목을 풀었습니다.')).toBeVisible();
});

async function openSecondProgressWindow(
  page: Page,
  config: unknown,
  action: ProgressAction,
  path: string,
) {
  const second = await page.context().newPage();
  await second.addInitScript((value) => {
    (window as unknown as { __DOLEUN_FAKE__?: unknown }).__DOLEUN_FAKE__ = value;
  }, config);
  const params = new URLSearchParams({ progress: action, path });
  await second.goto(`/?${params.toString()}`);
  return second;
}

test('세 진행 창이 동시에 진행되고 한 창을 취소해도 다른 창은 계속된다', async ({ page }) => {
  const config = {
    archives: {
      [ARCHIVE_A]: {
        entries: [
          { path: '001.png', isDir: false, size: 10 },
          { path: '002.png', isDir: false, size: 10 },
        ],
      },
      [ARCHIVE_B]: {
        entries: [{ path: '101.png', isDir: false, size: 10 }],
      },
      [ARCHIVE_C]: {
        entries: [{ path: '201.png', isDir: false, size: 10 }],
      },
    },
    extract: {
      [ARCHIVE_A]: { delayMs: 1500 },
      [ARCHIVE_B]: { delayMs: 1500 },
      [ARCHIVE_C]: { delayMs: 1200 },
    },
  };

  await openProgressWindow(page, config, 'extract_here', ARCHIVE_A);
  const second = await openSecondProgressWindow(page, config, 'extract_here', ARCHIVE_B);
  const third = await openSecondProgressWindow(page, config, 'extract_here', ARCHIVE_C);
  const pages = [page, second, third];

  for (const progressPage of pages) {
    await expect(progressPage.getByRole('heading', { name: '풀기 진행 중' })).toBeVisible();
    await expect(
      progressPage.getByRole('progressbar', { name: '풀기 진행률' }),
    ).toBeVisible();
  }

  await page.keyboard.press('Escape');
  await expect.poll(() => fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBe(true);
  await expect.poll(() => fakeFlag(page, '__DOLEUN_FAKE_CANCELLED__')).toHaveLength(1);
  expect(await fakeFlag(second, '__DOLEUN_FAKE_CANCELLED__')).toBeUndefined();
  expect(await fakeFlag(third, '__DOLEUN_FAKE_CANCELLED__')).toBeUndefined();
  await expect(second.getByRole('heading', { name: '풀기 진행 중' })).toBeVisible();

  await expect(second.getByRole('heading', { name: '풀기 완료' })).toBeVisible({
    timeout: 10000,
  });
  await expect(third.getByRole('heading', { name: '풀기 완료' })).toBeVisible({
    timeout: 10000,
  });
  await expect(second.getByText('1개 항목을 풀었습니다.')).toBeVisible();
  await expect(third.getByText('1개 항목을 풀었습니다.')).toBeVisible();
  for (const progressPage of [second, third]) {
    expect(await fakeFlag(progressPage, '__DOLEUN_FAKE_CANCELLED__')).toBeUndefined();
    expect(await fakeFlag(progressPage, '__DOLEUN_FAKE_CLOSED__')).toBeUndefined();
  }
});

test('메인 앱 창이 열려 있어도 진행 창이 따로 진행되고 메인 화면은 그대로다', async ({
  page,
}) => {
  const config = {
    pick: ARCHIVE_A,
    archives: {
      [ARCHIVE_A]: {
        entries: [
          { path: 'pages', isDir: true, size: 0 },
          { path: 'pages/001.png', isDir: false, size: 10 },
        ],
      },
      [ARCHIVE_B]: {
        entries: [{ path: '101.png', isDir: false, size: 10 }],
      },
    },
    extract: {
      [ARCHIVE_B]: { delayMs: 400 },
    },
  };
  await page.addInitScript((value) => {
    (window as unknown as { __DOLEUN_FAKE__?: unknown }).__DOLEUN_FAKE__ = value;
  }, config);
  await page.goto('/');
  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await expect(page.getByRole('heading', { name: '첫.zip' })).toBeVisible();
  await page.getByRole('button', { name: 'pages' }).dblclick();
  await expect(page.getByRole('button', { name: '001.png' })).toBeVisible();

  const progress = await openSecondProgressWindow(page, config, 'extract_here', ARCHIVE_B);
  await expect(progress.getByRole('heading', { name: '풀기 진행 중' })).toBeVisible();
  await expect(progress.getByRole('heading', { name: '풀기 완료' })).toBeVisible({
    timeout: 10000,
  });

  await expect(page.getByRole('heading', { name: '첫.zip' })).toBeVisible();
  await expect(page.getByRole('button', { name: '001.png' })).toBeVisible();
  await expect(page.getByRole('region', { name: '내부 뷰어' })).toHaveCount(0);
  expect(await fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBeUndefined();
  expect(await fakeFlag(page, '__DOLEUN_FAKE_EXTRACT_REQUESTS__')).toBeUndefined();
});

test('진행 창마다 오류와 작업 완료 동작을 독립적으로 처리한다', async ({ page }) => {
  const config = {
    archives: {
      [ARCHIVE_A]: {
        entries: [{ path: '001.png', isDir: false, size: 10 }],
      },
      [ARCHIVE_B]: {
        entries: [{ path: '101.png', isDir: false, size: 10 }],
      },
    },
    extract: {
      [ARCHIVE_A]: {
        startError: {
          code: 'corrupt_archive',
          message: '손상되었거나 지원하는 압축 형식이 아닙니다.',
        },
      },
      [ARCHIVE_B]: { delayMs: 300 },
    },
    settings: { completionAction: 'open_folder' },
  };

  await openProgressWindow(page, config, 'extract_here', ARCHIVE_A);
  const second = await openSecondProgressWindow(page, config, 'extract_here', ARCHIVE_B);

  await expect(page.getByRole('heading', { name: '풀기 중단됨' })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveText(
    '손상되었거나 지원하는 압축 형식이 아닙니다.',
  );
  expect(await fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBeUndefined();
  expect(await fakeFlag(page, '__DOLEUN_FAKE_REVEALED__')).toBeUndefined();

  await expect.poll(() => fakeFlag(second, '__DOLEUN_FAKE_CLOSED__')).toBe(true);
  await expect
    .poll(() => fakeFlag(second, '__DOLEUN_FAKE_REVEALED__'))
    .toEqual([DOWNLOADS]);
  await expect(page.getByRole('heading', { name: '풀기 중단됨' })).toBeVisible();
});

test('진행 창 안에서 ZIP 이름과 비밀번호를 확인한 뒤 압축하기를 마치고 완료 결과를 남긴다', async ({
  page,
}) => {
  await page.setViewportSize({ width: 400, height: 180 });
  await openProgressWindow(
    page,
    {
      folders: [FOLDER],
      create: { fileCount: 3, totalBytes: 3 * 1024 * 1024, delayMs: 800 },
      settings: { completionAction: 'show_completion' },
    },
    'create_zip',
    FOLDER,
  );

  const dialog = page.getByRole('dialog', { name: 'ZIP으로 압축하기' });
  await expect(dialog).toBeVisible();
  await expectProgressDialogFits(page);
  await expect(dialog.getByLabel('압축 파일 이름')).toHaveValue('만화.zip');

  await dialog.getByLabel('압축 파일 이름').fill('bad:name');
  await dialog.getByRole('button', { name: '압축하기' }).click();
  await expect(dialog.getByRole('alert')).toHaveText(
    '사용할 수 없는 문자가 있거나 올바르지 않은 이름입니다.',
  );
  await expectProgressDialogFits(page);

  await dialog.getByLabel('압축 파일 이름').fill('새이름');
  await dialog.getByLabel('비밀번호 (선택)').fill('open-sesame');
  await dialog.getByLabel('비밀번호 확인').fill('wrong');
  await dialog.getByRole('button', { name: '압축하기' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('비밀번호가 일치하지 않습니다.');

  await dialog.getByLabel('비밀번호 확인').fill('open-sesame');
  await dialog.getByRole('button', { name: '압축하기' }).click();
  await expect(dialog).toHaveCount(0);

  await expect(page.getByRole('heading', { name: '압축하기 진행 중' })).toBeVisible();
  const progressbar = page.getByRole('progressbar', { name: '압축하기 진행률' });
  await expect(progressbar).toBeVisible();
  await expect(progressbar).toHaveAttribute('aria-valuemax', String(3 * 1024 * 1024));
  await expect(page.getByRole('button', { name: '취소' })).toBeVisible();

  await expect(page.getByRole('heading', { name: '압축하기 완료' })).toBeVisible({ timeout: 10000 });
  await expect(page.getByText('3개 항목을 압축했습니다.')).toBeVisible();
  await expect(page.getByText(`위치: ${DOWNLOADS}\\새이름.zip`)).toBeVisible();
  expect(await fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBeUndefined();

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
    outputPath: `${DOWNLOADS}\\새이름.zip`,
    sources: [FOLDER],
    password: 'open-sesame',
  });

  await page.getByRole('button', { name: '닫기' }).click();
  await expect.poll(() => fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBe(true);
});

test('진행 창 ZIP 대화상자에서도 분할 크기를 고르고 검증하며 요청에 전달한다', async ({
  page,
}) => {
  await page.setViewportSize({ width: 400, height: 180 });
  await openProgressWindow(
    page,
    {
      folders: [FOLDER],
      create: { fileCount: 1, totalBytes: 1024, delayMs: 10 },
      settings: { completionAction: 'show_completion' },
    },
    'create_zip',
    FOLDER,
  );
  const dialog = page.getByRole('dialog', { name: 'ZIP으로 압축하기' });
  await expect(dialog).toBeVisible();
  await expectProgressDialogFits(page);
  const split = dialog.getByLabel('분할 크기');
  await expect(split).toHaveValue('none');
  await expect(split.locator('option')).toHaveText([
    '분할 안 함',
    '1GB',
    '2GB',
    '4GB',
    '직접 입력',
  ]);

  await split.selectOption('custom');
  await expectProgressDialogFits(page);
  const custom = dialog.getByLabel('직접 입력(MB)');
  await custom.fill('4097');
  await dialog.getByRole('button', { name: '압축하기' }).click();
  await expect(dialog.getByRole('alert')).toHaveText(
    '분할 크기는 1~4096 사이의 정수(MB)로 입력해 주세요.',
  );
  await expectProgressDialogFits(page);

  await custom.fill('64');
  await dialog.getByRole('button', { name: '압축하기' }).click();
  await expect(page.getByRole('heading', { name: '압축하기 완료' })).toBeVisible();
  const requests = await page.evaluate(
    () =>
      (window as unknown as {
        __DOLEUN_FAKE_CREATE_REQUESTS__?: { splitSizeBytes?: number | null }[];
      }).__DOLEUN_FAKE_CREATE_REQUESTS__ ?? [],
  );
  expect(requests.at(-1)?.splitSizeBytes).toBe(64 * 1024 * 1024);
});

test('진행 창의 ZIP 이름 대화상자에서 Esc를 누르면 압축하기를 시작하지 않고 대화상자를 닫는다', async ({
  page,
}) => {
  await openProgressWindow(page, { folders: [FOLDER] }, 'create_zip', FOLDER);
  const dialog = page.getByRole('dialog', { name: 'ZIP으로 압축하기' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('압축 파일 이름').focus();

  await page.keyboard.press('Escape');

  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '압축하기 중단됨' })).toBeVisible();
  await expect(page.getByText('중단됨: ZIP 파일이 저장되지 않았습니다.')).toBeVisible();
  expect(await fakeFlag(page, '__DOLEUN_FAKE_CREATE_REQUESTS__')).toBeUndefined();
  expect(await fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBeUndefined();
});

test('진행 창에서 ZIP 압축하기를 취소하면 이미 만든 파일 없이 중단 결과를 보여 준다', async ({
  page,
}) => {
  await openProgressWindow(
    page,
    { folders: [FOLDER], create: { fileCount: 4, delayMs: 600 } },
    'create_zip',
    FOLDER,
  );
  const dialog = page.getByRole('dialog', { name: 'ZIP으로 압축하기' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '압축하기' }).click();

  await expect(page.getByRole('heading', { name: '압축하기 진행 중' })).toBeVisible();
  await expect(page.getByRole('progressbar', { name: '압축하기 진행률' })).toBeVisible();
  await page.getByRole('button', { name: '취소' }).click();

  await expect(page.getByRole('heading', { name: '압축하기 중단됨' })).toBeVisible();
  await expect(page.getByText('중단됨: ZIP 파일이 저장되지 않았습니다.')).toBeVisible();
  await expect
    .poll(() => fakeFlag(page, '__DOLEUN_FAKE_CANCELLED__'))
    .toHaveLength(1);
  expect(await fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBeUndefined();
});

test('진행 창에서 같은 이름의 ZIP이 있으면 이름 바꿔 저장이나 덮어쓰기를 고른다', async ({
  page,
}) => {
  const config = {
    folders: [FOLDER],
    existingPaths: [ZIP_OUTPUT],
    create: { fileCount: 2, delayMs: 10 },
  };
  await openProgressWindow(page, config, 'create_zip', FOLDER);
  await page
    .getByRole('dialog', { name: 'ZIP으로 압축하기' })
    .getByRole('button', { name: '압축하기' })
    .click();

  const conflict = page.getByRole('dialog', { name: '같은 이름의 ZIP 파일이 있습니다' });
  await expect(conflict).toBeVisible();
  await expect(conflict.getByText('만화.zip')).toBeVisible();
  await conflict.getByRole('button', { name: '이름 바꿔 저장' }).click();
  await expect(conflict).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '압축하기 완료' })).toBeVisible();
  await expect(page.getByText(`위치: ${DOWNLOADS}\\만화 (1).zip`)).toBeVisible();

  const second = await openSecondProgressWindow(page, config, 'create_zip', FOLDER);
  await second
    .getByRole('dialog', { name: 'ZIP으로 압축하기' })
    .getByRole('button', { name: '압축하기' })
    .click();
  const overwrite = second.getByRole('dialog', { name: '같은 이름의 ZIP 파일이 있습니다' });
  await expect(overwrite).toBeVisible();
  await overwrite.getByRole('button', { name: '덮어쓰기' }).click();
  await expect(second.getByRole('heading', { name: '압축하기 완료' })).toBeVisible();
  await expect(second.getByText(`위치: ${ZIP_OUTPUT}`)).toBeVisible();
});

test('진행 창의 ZIP 이름 충돌 대화상자에서 취소를 고르면 압축하기를 취소한다', async ({
  page,
}) => {
  await openProgressWindow(
    page,
    {
      folders: [FOLDER],
      existingPaths: [ZIP_OUTPUT],
      create: { fileCount: 2, delayMs: 100 },
    },
    'create_zip',
    FOLDER,
  );
  await page
    .getByRole('dialog', { name: 'ZIP으로 압축하기' })
    .getByRole('button', { name: '압축하기' })
    .click();
  const conflict = page.getByRole('dialog', { name: '같은 이름의 ZIP 파일이 있습니다' });
  await expect(conflict).toBeVisible();
  await conflict.getByRole('button', { name: '취소' }).click();

  await expect(conflict).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '압축하기 중단됨' })).toBeVisible();
  await expect(page.getByText('중단됨: ZIP 파일이 저장되지 않았습니다.')).toBeVisible();
  await expect
    .poll(() => fakeFlag(page, '__DOLEUN_FAKE_CANCELLED__'))
    .toHaveLength(1);
  expect(await fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBeUndefined();
});

test('진행 창의 ZIP 이름 충돌 대화상자에서 Esc를 누르면 압축하기를 취소한다', async ({ page }) => {
  await openProgressWindow(
    page,
    {
      folders: [FOLDER],
      existingPaths: [ZIP_OUTPUT],
      create: { fileCount: 2, delayMs: 100 },
    },
    'create_zip',
    FOLDER,
  );
  await page
    .getByRole('dialog', { name: 'ZIP으로 압축하기' })
    .getByRole('button', { name: '압축하기' })
    .click();
  const conflict = page.getByRole('dialog', { name: '같은 이름의 ZIP 파일이 있습니다' });
  await expect(conflict).toBeVisible();

  await page.keyboard.press('Escape');

  await expect(conflict).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '압축하기 중단됨' })).toBeVisible();
  await expect(page.getByText('중단됨: ZIP 파일이 저장되지 않았습니다.')).toBeVisible();
  await expect
    .poll(() => fakeFlag(page, '__DOLEUN_FAKE_CANCELLED__'))
    .toHaveLength(1);
  expect(await fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBeUndefined();
});

test('진행 창의 ZIP 압축하기도 작업 완료 동작을 따른다', async ({ page }) => {
  const config = {
    folders: [FOLDER],
    create: { fileCount: 1, delayMs: 10 },
  };
  await openProgressWindow(
    page,
    { ...config, settings: { completionAction: 'open_folder' } },
    'create_zip',
    FOLDER,
  );
  await page
    .getByRole('dialog', { name: 'ZIP으로 압축하기' })
    .getByRole('button', { name: '압축하기' })
    .click();
  await expect.poll(() => fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBe(true);
  await expect
    .poll(() => fakeFlag(page, '__DOLEUN_FAKE_REVEALED__'))
    .toEqual([DOWNLOADS]);

  const second = await openSecondProgressWindow(
    page,
    { ...config, settings: { completionAction: 'close_silently' } },
    'create_zip',
    FOLDER,
  );
  await second
    .getByRole('dialog', { name: 'ZIP으로 압축하기' })
    .getByRole('button', { name: '압축하기' })
    .click();
  await expect.poll(() => fakeFlag(second, '__DOLEUN_FAKE_CLOSED__')).toBe(true);
  expect(await fakeFlag(second, '__DOLEUN_FAKE_REVEALED__')).toBeUndefined();
});

test('진행 창의 ZIP 압축하기 오류는 창에 남고 닫을 수 있다', async ({ page }) => {
  await openProgressWindow(
    page,
    {
      folders: [FOLDER],
      create: {
        startError: {
          code: 'io_error',
          message: '압축 파일을 저장하지 못했습니다.',
        },
      },
    },
    'create_zip',
    FOLDER,
  );
  await page
    .getByRole('dialog', { name: 'ZIP으로 압축하기' })
    .getByRole('button', { name: '압축하기' })
    .click();

  await expect(page.getByRole('heading', { name: '압축하기 중단됨' })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveText('압축 파일을 저장하지 못했습니다.');
  expect(await fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBeUndefined();
  await page.getByRole('button', { name: '닫기' }).click();
  await expect.poll(() => fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBe(true);
});

test('진행 창의 비밀번호 대화상자에서 Esc를 누르면 작업을 취소하고 대화상자를 닫는다', async ({
  page,
}) => {
  await openProgressWindow(
    page,
    {
      archives: {
        [ARCHIVE_A]: {
          entries: [{ path: '001.png', isDir: false, size: 10 }],
          password: 'secret',
        },
      },
    },
    'extract_here',
    ARCHIVE_A,
  );
  const dialog = page.getByRole('dialog', { name: '비밀번호가 필요합니다' });
  await expect(dialog).toBeVisible();

  await page.keyboard.press('Escape');

  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '풀기 중단됨' })).toBeVisible();
  await expect(page.getByText('중단됨: 이미 0개 풀림')).toBeVisible();
  expect(await fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBeUndefined();
});

test('진행 창의 이름 충돌 대화상자에서 Esc를 누르면 작업을 취소하고 이미 풀린 파일은 남긴다', async ({
  page,
}) => {
  await openProgressWindow(
    page,
    {
      archives: {
        [ARCHIVE_A]: {
          entries: [
            { path: '001.png', isDir: false, size: 10 },
            { path: '002.png', isDir: false, size: 10 },
            { path: '003.png', isDir: false, size: 10 },
          ],
        },
      },
      extract: { [ARCHIVE_A]: { conflicts: ['002.png'], delayMs: 10 } },
    },
    'extract_here',
    ARCHIVE_A,
  );
  const dialog = page.getByRole('dialog', { name: '같은 이름의 파일이 있습니다' });
  await expect(dialog).toBeVisible();

  await page.keyboard.press('Escape');

  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '풀기 중단됨' })).toBeVisible();
  await expect(page.getByText('중단됨: 이미 1개 풀림')).toBeVisible();
  await expect
    .poll(() => fakeFlag(page, '__DOLEUN_FAKE_CANCELLED__'))
    .toHaveLength(1);
  expect(await fakeFlag(page, '__DOLEUN_FAKE_CLOSED__')).toBeUndefined();
});

test('진행 창의 이름 충돌에서 모두 적용을 고르면 다음 충돌은 다시 묻지 않는다', async ({
  page,
}) => {
  await openProgressWindow(
    page,
    {
      archives: {
        [ARCHIVE_A]: {
          entries: [
            { path: '001.png', isDir: false, size: 10 },
            { path: '002.png', isDir: false, size: 10 },
            { path: '003.png', isDir: false, size: 10 },
          ],
        },
      },
      extract: { [ARCHIVE_A]: { conflicts: ['001.png', '002.png'], delayMs: 10 } },
    },
    'extract_here',
    ARCHIVE_A,
  );
  const dialog = page.getByRole('dialog', { name: '같은 이름의 파일이 있습니다' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('모두 적용').check();
  await dialog.getByRole('button', { name: '이름 바꿔 저장' }).click();

  await expect(page.getByRole('heading', { name: '풀기 완료' })).toBeVisible();
  await expect(page.getByText('3개 항목을 풀었습니다.')).toBeVisible();
  const decisions = await page.evaluate(
    () =>
      (window as unknown as {
        __DOLEUN_FAKE_CONFLICT_DECISIONS__?: {
          resolution: { action: string; applyAll: boolean };
        }[];
      }).__DOLEUN_FAKE_CONFLICT_DECISIONS__ ?? [],
  );
  expect(decisions).toHaveLength(1);
  expect(decisions[0].resolution).toEqual({ action: 'rename', applyAll: true });
});
