import { expect, test, type Page } from '@playwright/test';
import { openSettingsFromMenu } from './floating-menu';

const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const DOWNLOADS = 'C:\\Users\\tester\\Downloads';
const ARCHIVE_PATH = `${DOWNLOADS}\\comic.zip`;
const FOLDER = `${DOWNLOADS}\\folder`;

const entries = [
  { path: 'folderA', isDir: true, size: 0 },
  { path: 'folderA/1.png', isDir: false, size: 10 },
  { path: 'folderA/2.png', isDir: false, size: 10 },
  { path: 'folderA/note.txt', isDir: false, size: 5 },
  { path: 'folderB', isDir: true, size: 0 },
  { path: 'folderB/3.png', isDir: false, size: 10 },
  { path: 'folderC-empty', isDir: true, size: 0 },
  { path: 'cover.png', isDir: false, size: 10 },
  { path: 'readme.md', isDir: false, size: 12 },
];

const images = {
  'folderA/1.png': PNG_DATA_URL,
  'folderA/2.png': PNG_DATA_URL,
  'folderB/3.png': PNG_DATA_URL,
  'cover.png': PNG_DATA_URL,
};

async function setupFake(page: Page, config: unknown) {
  await page.addInitScript((value) => {
    (window as unknown as { __DOLEUN_FAKE__?: unknown }).__DOLEUN_FAKE__ = value;
  }, config);
  await page.goto('/');
}

async function openArchive(page: Page, config: Record<string, unknown> = {}) {
  await setupFake(page, {
    pick: ARCHIVE_PATH,
    archives: { [ARCHIVE_PATH]: { entries, images } },
    ...config,
  });
  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await expect(page.getByRole('heading', { name: 'comic.zip' })).toBeVisible();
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

function row(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true });
}

test('목록을 열면 첫 항목에 포커스되고 위/아래로 옮기며 양끝에서 멈춘다', async ({ page }) => {
  await openArchive(page);

  await expect(row(page, 'folderA')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(row(page, 'folderB')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(row(page, 'folderC-empty')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(row(page, 'cover.png')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(row(page, 'readme.md')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(row(page, 'readme.md')).toBeFocused();

  await page.keyboard.press('ArrowUp');
  await expect(row(page, 'cover.png')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(row(page, 'folderC-empty')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(row(page, 'folderB')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(row(page, 'folderA')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(row(page, 'folderA')).toBeFocused();
});

test('방향키로 하이라이트를 옮겨도 체크박스 선택은 유지되고 클릭한 행에서 이어진다', async ({
  page,
}) => {
  await openArchive(page);

  await page.getByRole('checkbox', { name: 'folderA 선택' }).check();
  await row(page, 'folderA').click();
  await expect(row(page, 'folderA')).toBeFocused();

  await page.keyboard.press('ArrowDown');
  await expect(row(page, 'folderB')).toBeFocused();
  await expect(page.getByRole('checkbox', { name: 'folderA 선택' })).toBeChecked();
  await expect(page.getByText('1개 선택됨')).toBeVisible();
});

test('Enter로 폴더에 들어가고 내부 뷰어를 열며 비이미지 항목에는 안내를 띄운다', async ({
  page,
}) => {
  await openArchive(page);
  await expect(row(page, 'folderA')).toBeFocused();

  await page.keyboard.press('Enter');
  await expect(row(page, '1.png')).toBeFocused();

  await page.keyboard.press('Enter');
  const viewer = page.getByRole('region', { name: '내부 뷰어' });
  await expect(viewer).toBeVisible();
  await expect(viewer.getByRole('img', { name: '1.png' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  await expect(row(page, '1.png')).toBeFocused();

  await page.keyboard.press('ArrowDown');
  await expect(row(page, '2.png')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(row(page, 'note.txt')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toHaveText('내부에서 열 수 없는 형식입니다.');
  await expect(viewer).toHaveCount(0);
  await expect(row(page, 'note.txt')).toBeFocused();
});

test('Enter 반복 입력으로는 폴더에 들어간 직후 첫 항목을 바로 열지 않는다', async ({ page }) => {
  await openArchive(page);
  await expect(row(page, 'folderA')).toBeFocused();

  await page.keyboard.press('Enter');
  await expect(row(page, '1.png')).toBeFocused();

  await page.evaluate(() => {
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true }),
    );
  });
  await expect(row(page, '1.png')).toBeFocused();
  await expect(page.getByRole('region', { name: '내부 뷰어' })).toHaveCount(0);
});

test('오른쪽/왼쪽 키로 폴더를 오가고 돌아오면 방금 들어갔던 폴더가 하이라이트된다', async ({
  page,
}) => {
  await openArchive(page);
  await page.keyboard.press('ArrowDown');
  await expect(row(page, 'folderB')).toBeFocused();

  await page.keyboard.press('ArrowRight');
  await expect(row(page, '3.png')).toBeFocused();
  await expect(page.getByRole('navigation', { name: '현재 경로' })).toBeVisible();

  await page.keyboard.press('ArrowLeft');
  await expect(row(page, 'folderB')).toBeFocused();
  await expect(page.getByRole('navigation', { name: '현재 경로' })).toHaveCount(0);

  await page.keyboard.press('ArrowLeft');
  await expect(row(page, 'folderB')).toBeFocused();
  await expect(page.getByRole('navigation', { name: '현재 경로' })).toHaveCount(0);

  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(row(page, 'cover.png')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(row(page, 'cover.png')).toBeFocused();
  await expect(page.getByRole('region', { name: '내부 뷰어' })).toHaveCount(0);
});

test('빈 폴더에 들어가면 포커스할 행이 없고 왼쪽 키로 상위 폴더에 돌아온다', async ({
  page,
}) => {
  await openArchive(page);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(row(page, 'folderC-empty')).toBeFocused();

  await page.keyboard.press('Enter');
  await expect(page.getByText('이 폴더는 비어 있습니다.')).toBeVisible();
  await expect(page.locator('.entry-row')).toHaveCount(0);
  expect(
    await page.evaluate(() => document.activeElement?.classList.contains('entry-row') ?? false),
  ).toBe(false);

  await page.keyboard.press('ArrowLeft');
  await expect(row(page, 'folderC-empty')).toBeFocused();
});

test('긴 목록에서는 방향키로 옮긴 항목이 항상 보이도록 스크롤한다', async ({ page }) => {
  const longEntries = Array.from({ length: 80 }, (_, index) => ({
    path: `page-${index + 1}.png`,
    isDir: false,
    size: 10,
  }));
  await setupFake(page, {
    pick: ARCHIVE_PATH,
    archives: { [ARCHIVE_PATH]: { entries: longEntries, images: {} } },
  });
  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await expect(page.getByRole('heading', { name: 'comic.zip' })).toBeVisible();
  await expect(row(page, 'page-1.png')).toBeFocused();

  for (let step = 0; step < 45; step += 1) {
    await page.keyboard.press('ArrowDown');
  }
  const target = row(page, 'page-46.png');
  await expect(target).toBeFocused();
  await expect
    .poll(() =>
      target.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const main = element.closest('.main')!.getBoundingClientRect();
        return rect.top >= main.top - 1 && rect.bottom <= main.bottom + 1;
      }),
    )
    .toBe(true);
  expect(await page.locator('.main').evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
});

test('메뉴가 열려 있으면 목록 방향키·Enter를 무시한다', async ({ page }) => {
  await openArchive(page);
  await page.getByRole('button', { name: '메뉴' }).click();
  await expect(page.getByRole('menu')).toBeVisible();

  await row(page, 'folderA').focus();
  await page.keyboard.press('ArrowDown');
  await expect(row(page, 'folderA')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(row(page, 'folderA')).toBeFocused();
  await expect(row(page, '1.png')).toHaveCount(0);
  await expect(page.getByRole('region', { name: '내부 뷰어' })).toHaveCount(0);

  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
});

test('ZIP 이름 대화상자가 열려 있으면 목록 방향키·Enter를 무시한다', async ({ page }) => {
  await openArchive(page, { folders: [FOLDER] });
  await dropPaths(page, [FOLDER]);
  const dialog = page.getByRole('dialog', { name: 'ZIP으로 압축하기' });
  await expect(dialog).toBeVisible();

  await row(page, 'folderA').focus();
  await page.keyboard.press('ArrowDown');
  await expect(row(page, 'folderA')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(row(page, 'folderA')).toBeFocused();
  await expect(dialog).toBeVisible();
  await expect(row(page, '1.png')).toHaveCount(0);
});

test('비밀번호 대화상자가 목록 위에 열려 있으면 방향키·Enter를 무시한다', async ({ page }) => {
  await openArchive(page, {
    archives: {
      [ARCHIVE_PATH]: {
        entries,
        images,
        password: 'secret',
        passwordRequiredForList: false,
      },
    },
  });
  await page.getByRole('button', { name: '전체 풀기' }).click();
  const dialog = page.getByRole('dialog', { name: '비밀번호가 필요합니다' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('비밀번호')).toBeFocused();

  await row(page, 'folderA').focus();
  await page.keyboard.press('ArrowDown');
  await expect(row(page, 'folderA')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(row(page, 'folderA')).toBeFocused();
  await expect(dialog).toBeVisible();
  await expect(row(page, '1.png')).toHaveCount(0);
});

test('홈 화면과 설정 화면에서는 목록 방향키·Enter가 동작하지 않는다', async ({ page }) => {
  await setupFake(page, {
    pick: ARCHIVE_PATH,
    archives: { [ARCHIVE_PATH]: { entries, images } },
  });
  await expect(page.getByRole('heading', { name: '압축 파일 열기' })).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: '압축 파일 열기' })).toBeVisible();
  await expect(page.locator('.entry-row')).toHaveCount(0);

  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await expect(page.getByRole('heading', { name: 'comic.zip' })).toBeVisible();
  await openSettingsFromMenu(page);
  await expect(page.getByRole('heading', { name: '설정' })).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: '설정' })).toBeVisible();
  await expect(page.locator('.entry-row')).toHaveCount(0);
  await expect(page.getByRole('region', { name: '내부 뷰어' })).toHaveCount(0);
});
