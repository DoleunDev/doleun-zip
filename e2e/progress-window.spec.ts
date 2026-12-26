import { expect, test, type Page } from '@playwright/test';

const DOWNLOADS = 'C:\\Users\\tester\\Downloads';
const ARCHIVE_A = `${DOWNLOADS}\\첫.zip`;
const ARCHIVE_B = `${DOWNLOADS}\\둘.zip`;
const ARCHIVE_C = `${DOWNLOADS}\\셋.zip`;

async function openProgressWindow(
  page: Page,
  config: unknown,
  action: 'extract_here' | 'extract_each',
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
  await expect(progressbar).toHaveAttribute('aria-valuemax', '2');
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
  await expect.poll(() => progressbar.getAttribute('aria-valuenow')).toBe('1');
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
  action: 'extract_here' | 'extract_each',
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
