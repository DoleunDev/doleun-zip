import { expect, test, type Page } from '@playwright/test';

const ARCHIVE_A = 'C:\\Users\\tester\\Downloads\\첫.zip';
const ARCHIVE_B = 'C:\\Users\\tester\\Downloads\\둘.zip';
const DOWNLOADS = 'C:\\Users\\tester\\Downloads';
const FOLDER = `${DOWNLOADS}\\만화`;
const PARENT = `${DOWNLOADS}\\parent`;

type CreateRequestRecord = {
  outputPath: string;
  sources: string[];
  password?: string | null;
  splitSizeBytes?: number | null;
};
type CreateResultRecord = {
  outputPath: string;
  addedCount: number;
  status: string;
};

async function setupFake(page: Page, config: unknown) {
  await page.addInitScript((value) => {
    (window as unknown as { __DOLEUN_FAKE__?: unknown }).__DOLEUN_FAKE__ = value;
  }, config);
  await page.goto('/');
  await expect(page.getByRole('button', { name: '압축 파일 열기' })).toBeVisible();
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

async function createRequests(page: Page): Promise<CreateRequestRecord[]> {
  return page.evaluate(
    () =>
      (window as unknown as { __DOLEUN_FAKE_CREATE_REQUESTS__?: CreateRequestRecord[] })
        .__DOLEUN_FAKE_CREATE_REQUESTS__ ?? [],
  );
}

async function createResults(page: Page): Promise<CreateResultRecord[]> {
  return page.evaluate(
    () =>
      (window as unknown as { __DOLEUN_FAKE_CREATE_RESULTS__?: CreateResultRecord[] })
        .__DOLEUN_FAKE_CREATE_RESULTS__ ?? [],
  );
}

test('압축 파일 하나를 끌어다 놓으면 바로 열리고 여러 개면 목록에서 골라 연다', async ({ page }) => {
  await setupFake(page, {
    archives: {
      [ARCHIVE_A]: {
        entries: [{ path: 'first.txt', isDir: false, size: 5 }],
      },
      [ARCHIVE_B]: {
        entries: [{ path: 'second.txt', isDir: false, size: 5 }],
      },
    },
  });

  await dropPaths(page, [ARCHIVE_A]);
  await expect(page.getByRole('heading', { name: '첫.zip' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'first.txt' })).toBeVisible();

  await dropPaths(page, [ARCHIVE_A, ARCHIVE_B]);
  await expect(page.getByRole('heading', { name: '압축 파일 선택' })).toBeVisible();
  await expect(page.getByRole('button', { name: '첫.zip' })).toBeVisible();
  await page.getByRole('button', { name: '둘.zip' }).click();
  await expect(page.getByRole('heading', { name: '둘.zip' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'second.txt' })).toBeVisible();
});

test('폴더를 끌어다 놓으면 기본 이름과 비밀번호를 정해 ZIP으로 압축한다', async ({ page }) => {
  await setupFake(page, {
    folders: [FOLDER],
    create: { fileCount: 3, delayMs: 40 },
  });

  await dropPaths(page, [FOLDER]);
  const dialog = page.getByRole('dialog', { name: 'ZIP으로 압축하기' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('압축 파일 이름')).toHaveValue('만화.zip');

  await dialog.getByLabel('압축 파일 이름').fill('bad:name');
  await dialog.getByRole('button', { name: '압축하기' }).click();
  await expect(dialog.getByRole('alert')).toHaveText(
    '사용할 수 없는 문자가 있거나 올바르지 않은 이름입니다.',
  );

  await dialog.getByLabel('압축 파일 이름').fill('새이름');
  await dialog.getByLabel('비밀번호 (선택)').fill('open-sesame');
  await dialog.getByLabel('비밀번호 확인').fill('wrong');
  await dialog.getByRole('button', { name: '압축하기' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('비밀번호가 일치하지 않습니다.');
  await expect(dialog).toBeVisible();

  await dialog.getByLabel('비밀번호 확인').fill('open-sesame');
  await dialog.getByRole('button', { name: '압축하기' }).click();
  await expect(dialog).toHaveCount(0);

  await expect(page.getByRole('heading', { name: '압축하기 완료' })).toBeVisible();
  await expect(page.getByText('3개 항목을 압축했습니다.')).toBeVisible();
  await expect(page.getByText(`위치: ${DOWNLOADS}\\새이름.zip`)).toBeVisible();

  const requests = await createRequests(page);
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    outputPath: `${DOWNLOADS}\\새이름.zip`,
    sources: [FOLDER],
    password: 'open-sesame',
  });

  await page.getByRole('button', { name: '폴더 열기' }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __DOLEUN_FAKE_REVEALED__?: string[] }).__DOLEUN_FAKE_REVEALED__,
      ),
    )
    .toEqual([DOWNLOADS]);
});

test('압축을 취소하면 완료 화면 없이 중단 결과를 보여 주고 비밀번호를 비울 수 있다', async ({
  page,
}) => {
  await setupFake(page, {
    folders: [FOLDER],
    create: { fileCount: 4, delayMs: 500 },
  });

  await dropPaths(page, [FOLDER]);
  const dialog = page.getByRole('dialog', { name: 'ZIP으로 압축하기' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('압축 파일 이름')).toHaveValue('만화.zip');
  await dialog.getByLabel('비밀번호 (선택)').fill('temporary');
  await dialog.getByLabel('비밀번호 확인').fill('temporary');
  await dialog.getByLabel('비밀번호 (선택)').fill('');
  await dialog.getByLabel('비밀번호 확인').fill('');
  await dialog.getByRole('button', { name: '압축하기' }).click();

  await expect(page.getByRole('heading', { name: '압축하기 진행 중' })).toBeVisible();
  await expect(page.getByRole('progressbar', { name: '압축하기 진행률' })).toBeVisible();
  await page.getByRole('button', { name: '취소' }).click();

  await expect(page.getByRole('heading', { name: '압축하기 중단됨' })).toBeVisible();
  await expect(page.getByText('중단됨: ZIP 파일이 저장되지 않았습니다.')).toBeVisible();

  const requests = await createRequests(page);
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    outputPath: `${DOWNLOADS}\\만화.zip`,
    password: null,
  });
});

test('같은 이름의 ZIP이 있으면 덮어쓰기·이름 바꿔 저장·취소를 고를 수 있다', async ({ page }) => {
  const existing = `${DOWNLOADS}\\만화.zip`;
  await setupFake(page, {
    folders: [FOLDER],
    existingPaths: [existing],
    create: { fileCount: 2, delayMs: 150 },
  });

  await dropPaths(page, [FOLDER]);
  await page.getByRole('dialog', { name: 'ZIP으로 압축하기' }).getByRole('button', { name: '압축하기' }).click();

  let conflict = page.getByRole('dialog', { name: '같은 이름의 ZIP 파일이 있습니다' });
  await expect(conflict).toBeVisible();
  await expect(conflict.getByText('만화.zip')).toBeVisible();
  await conflict.getByRole('button', { name: '이름 바꿔 저장' }).click();
  await expect(conflict).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '압축하기 진행 중' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '압축하기 완료' })).toBeVisible();
  await expect(page.getByText(`위치: ${DOWNLOADS}\\만화 (1).zip`)).toBeVisible();
  expect((await createResults(page)).at(-1)).toMatchObject({
    outputPath: `${DOWNLOADS}\\만화 (1).zip`,
    status: 'completed',
  });

  await page.getByRole('button', { name: '목록으로' }).click();
  await dropPaths(page, [FOLDER]);
  await page.getByRole('dialog', { name: 'ZIP으로 압축하기' }).getByRole('button', { name: '압축하기' }).click();
  conflict = page.getByRole('dialog', { name: '같은 이름의 ZIP 파일이 있습니다' });
  await expect(conflict).toBeVisible();
  await conflict.getByRole('button', { name: '덮어쓰기' }).click();
  await expect(conflict).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '압축하기 완료' })).toBeVisible();
  await expect(page.getByText(`위치: ${DOWNLOADS}\\만화.zip`)).toBeVisible();
  expect((await createResults(page)).at(-1)).toMatchObject({
    outputPath: `${DOWNLOADS}\\만화.zip`,
    status: 'completed',
  });

  await page.getByRole('button', { name: '목록으로' }).click();
  await dropPaths(page, [FOLDER]);
  await page.getByRole('dialog', { name: 'ZIP으로 압축하기' }).getByRole('button', { name: '압축하기' }).click();
  conflict = page.getByRole('dialog', { name: '같은 이름의 ZIP 파일이 있습니다' });
  await expect(conflict).toBeVisible();
  await conflict.getByRole('button', { name: '취소' }).click();
  await expect(page.getByRole('heading', { name: '압축하기 중단됨' })).toBeVisible();
  expect((await createResults(page)).at(-1)).toMatchObject({
    status: 'cancelled',
  });
});

test('분할 크기를 고르면 직접 입력을 검증하고 요청에 바이트 값을 보내며 다시 열면 초기화된다', async ({
  page,
}) => {
  await setupFake(page, {
    folders: [FOLDER],
    create: { fileCount: 1, delayMs: 10 },
  });

  await dropPaths(page, [FOLDER]);
  let dialog = page.getByRole('dialog', { name: 'ZIP으로 압축하기' });
  await expect(dialog).toBeVisible();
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
  const custom = dialog.getByLabel('직접 입력(MB)');
  await expect(custom).toBeVisible();
  for (const invalid of ['0', '4097', '1.5', 'abc']) {
    await custom.fill(invalid);
    await dialog.getByRole('button', { name: '압축하기' }).click();
    await expect(dialog.getByRole('alert')).toHaveText(
      '분할 크기는 1~4096 사이의 정수(MB)로 입력해 주세요.',
    );
    await expect(dialog).toBeVisible();
  }

  await custom.fill('100');
  await dialog.getByRole('button', { name: '압축하기' }).click();
  await expect(page.getByRole('heading', { name: '압축하기 완료' })).toBeVisible();
  expect((await createRequests(page)).at(-1)).toMatchObject({
    splitSizeBytes: 100 * 1024 * 1024,
  });

  await page.getByRole('button', { name: '목록으로' }).click();
  await dropPaths(page, [FOLDER]);
  dialog = page.getByRole('dialog', { name: 'ZIP으로 압축하기' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('분할 크기')).toHaveValue('none');
  await expect(dialog.getByLabel('직접 입력(MB)')).toHaveCount(0);

  await dialog.getByLabel('압축 파일 이름').fill('둘째');
  await dialog.getByLabel('분할 크기').selectOption('1gb');
  await dialog.getByRole('button', { name: '압축하기' }).click();
  await expect(page.getByRole('heading', { name: '압축하기 완료' })).toBeVisible();
  expect((await createRequests(page)).at(-1)).toMatchObject({
    splitSizeBytes: 1024 * 1024 * 1024,
  });
});

test('여러 항목을 끌어다 놓으면 상위 폴더 이름을 기본 이름으로 쓰고 완료 동작 설정을 따른다', async ({
  page,
}) => {
  const file = `${PARENT}\\note.txt`;
  const folder = `${PARENT}\\folder`;
  await setupFake(page, {
    files: [file],
    folders: [folder],
    pickFolder: FOLDER,
    settings: { completionAction: 'open_folder' },
    create: { fileCount: 1, delayMs: 20 },
  });

  await dropPaths(page, [file, folder]);
  const dialog = page.getByRole('dialog', { name: 'ZIP으로 압축하기' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('압축 파일 이름')).toHaveValue('parent.zip');
  await dialog.getByRole('button', { name: '취소' }).click();

  await page.getByRole('button', { name: 'ZIP으로 압축하기' }).click();
  const folderDialog = page.getByRole('dialog', { name: 'ZIP으로 압축하기' });
  await expect(folderDialog).toBeVisible();
  await expect(folderDialog.getByLabel('압축 파일 이름')).toHaveValue('만화.zip');
  await folderDialog.getByRole('button', { name: '압축하기' }).click();

  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __DOLEUN_FAKE_REVEALED__?: string[] }).__DOLEUN_FAKE_REVEALED__,
      ),
    )
    .toEqual([DOWNLOADS]);
  await expect(page.getByRole('heading', { name: '압축하기 완료' })).toHaveCount(0);
  expect((await createRequests(page)).at(-1)).toMatchObject({
    outputPath: `${DOWNLOADS}\\만화.zip`,
    sources: [FOLDER],
    password: null,
  });
});
