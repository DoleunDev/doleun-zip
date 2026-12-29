import { expect, test, type Page } from '@playwright/test';

const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const ARCHIVE_PATH = 'C:\\Users\\tester\\Downloads\\comic.zip';

const entries = [
  { path: 'pages', isDir: true, size: 0 },
  ...Array.from({ length: 12 }, (_, index) => ({
    path: `pages/${index + 1}.png`,
    isDir: false,
    size: 10,
  })),
];
const images = Object.fromEntries(
  entries
    .filter((entry) => !entry.isDir)
    .map((entry) => [entry.path, PNG_DATA_URL]),
);

async function setupFake(page: Page, extra: Record<string, unknown> = {}) {
  await page.addInitScript(
    (value) => {
      (window as unknown as { __DOLEUN_FAKE__?: unknown }).__DOLEUN_FAKE__ = value;
    },
    {
      pick: ARCHIVE_PATH,
      archives: { [ARCHIVE_PATH]: { entries, images } },
      ...extra,
    },
  );
  await page.goto('/');
}

async function openViewer(page: Page, image = '1.png') {
  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await expect(page.getByRole('heading', { name: 'comic.zip' })).toBeVisible();
  await page.getByRole('button', { name: 'pages', exact: true }).dblclick();
  await page.getByRole('button', { name: image, exact: true }).dblclick();
  const viewer = page.getByRole('region', { name: '내부 뷰어' });
  await expect(viewer).toBeVisible();
  return viewer;
}

test('하단 페이지 숫자 버튼을 누르면 현재 쪽이 전체 선택된 입력칸이 열리고 Enter로 이동한다', async ({
  page,
}) => {
  await setupFake(page);
  const viewer = await openViewer(page, '10.png');
  const position = viewer.getByRole('button', { name: '페이지 위치' });
  await expect(position).toHaveText('10 / 12');

  await position.click();
  const input = viewer.getByRole('textbox', { name: '쪽 번호' });
  await expect(input).toBeVisible();
  await expect(input).toHaveValue('10');
  await expect
    .poll(() =>
      input.evaluate((element) => {
        const field = element as HTMLInputElement;
        return [field.selectionStart, field.selectionEnd];
      }),
    )
    .toEqual([0, 2]);

  await page.keyboard.type('4');
  await page.keyboard.press('Enter');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('4 / 12');
  await expect(viewer.getByRole('img', { name: '4.png' })).toBeVisible();
  await expect(input).toHaveCount(0);
});

test('G 키로 입력칸을 열고 두 장 보기에서는 앞쪽 쪽 번호를 채운 뒤 해당 묶음으로 이동한다', async ({
  page,
}) => {
  await setupFake(page, { settings: { defaultViewMode: 'double' } });
  const viewer = await openViewer(page, '4.png');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3-4 / 12');

  await page.keyboard.press('g');
  const input = viewer.getByRole('textbox', { name: '쪽 번호' });
  await expect(input).toBeVisible();
  await expect(input).toHaveValue('3');

  await page.keyboard.type('8');
  await page.keyboard.press('Enter');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('7-8 / 12');
  await expect(viewer.getByRole('img', { name: '7.png' })).toBeVisible();
  await expect(viewer.getByRole('img', { name: '8.png' })).toBeVisible();
  await expect(input).toHaveCount(0);

  await page.keyboard.press('G');
  await expect(input).toHaveValue('7');
  await page.keyboard.type('10');
  await page.keyboard.press('Enter');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('9-10 / 12');
  await expect(input).toHaveCount(0);
});

test('세로 스크롤 보기에서 쪽 번호로 이동하면 그 페이지가 화면에 온다', async ({ page }) => {
  await setupFake(page, { settings: { defaultViewMode: 'vertical' } });
  const viewer = await openViewer(page, '2.png');
  const position = viewer.getByLabel('페이지 위치');
  await expect(position).toHaveText('2 / 12');

  await page.keyboard.press('g');
  const input = viewer.getByRole('textbox', { name: '쪽 번호' });
  await expect(input).toHaveValue('2');
  await page.keyboard.type('10');
  await page.keyboard.press('Enter');
  await expect(position).toHaveText('10 / 12');
  await expect(input).toHaveCount(0);

  const imageInView = (name: string) =>
    viewer.getByRole('img', { name }).evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const container = element.closest('.viewer-scroll')!.getBoundingClientRect();
      return rect.top >= container.top - 2 && rect.top < container.bottom;
    });
  await expect.poll(() => imageInView('10.png')).toBe(true);
  await expect.poll(() =>
    viewer.locator('.viewer-scroll').evaluate((element) => element.scrollTop),
  ).toBeGreaterThan(1000);
});

test('범위를 벗어나거나 숫자가 아닌 입력은 한국어 안내를 보여 주고 입력칸을 유지한다', async ({
  page,
}) => {
  await setupFake(page);
  const viewer = await openViewer(page);
  await page.keyboard.press('g');
  const input = viewer.getByRole('textbox', { name: '쪽 번호' });

  for (const invalid of ['0', '13', 'abc', '1.5', '']) {
    await input.fill(invalid);
    await page.keyboard.press('Enter');
    await expect(viewer.getByRole('alert')).toHaveText(
      '1~12 사이의 쪽 번호를 입력해 주세요.',
    );
    await expect(input).toBeVisible();
    await expect(input).toHaveValue(invalid);
    await expect(viewer.getByLabel('페이지 위치')).toHaveText('1 / 12');
  }

  await input.fill('12');
  await page.keyboard.press('Enter');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('12 / 12');
  await expect(viewer.getByRole('alert')).toHaveCount(0);
  await expect(input).toHaveCount(0);
});

test('입력칸에서 Esc는 입력칸만 닫고 바깥 클릭도 닫으며 뷰어는 유지된다', async ({ page }) => {
  await setupFake(page);
  const viewer = await openViewer(page, '5.png');
  const input = viewer.getByRole('textbox', { name: '쪽 번호' });

  await page.keyboard.press('g');
  await expect(input).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(input).toHaveCount(0);
  await expect(viewer).toBeVisible();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('5 / 12');

  await viewer.getByRole('button', { name: '페이지 위치' }).click();
  await expect(input).toBeVisible();
  const stage = await viewer.locator('.viewer-frame').boundingBox();
  expect(stage).not.toBeNull();
  await page.mouse.click(stage!.x + 4, stage!.y + 4);
  await expect(input).toHaveCount(0);
  await expect(viewer).toBeVisible();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('5 / 12');
});

test('하단 페이지 버튼은 키보드 초점에서 기존 focus-visible 윤곽선을 보여 준다', async ({
  page,
}) => {
  await setupFake(page);
  const viewer = await openViewer(page);
  const button = viewer.getByRole('button', { name: '페이지 위치' });
  for (let step = 0; step < 12; step += 1) {
    if (await button.evaluate((element) => element === document.activeElement)) break;
    await page.keyboard.press('Tab');
  }
  await expect.poll(() =>
    button.evaluate((element) => element === document.activeElement),
  ).toBe(true);
  const outline = await button.evaluate((element) => {
    const style = getComputedStyle(element);
    return { style: style.outlineStyle, width: style.outlineWidth };
  });
  expect(outline.style).toBe('solid');
  expect(outline.width).toBe('2px');
});

test('메뉴·대화상자가 열려 있거나 입력 요소에 초점이 있을 때 G를 무시하고 기존 단축키는 유지한다', async ({
  page,
}) => {
  await setupFake(page);
  const viewer = await openViewer(page);
  const goInput = viewer.getByRole('textbox', { name: '쪽 번호' });

  await page.getByRole('button', { name: '메뉴' }).click();
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('g');
  await expect(goInput).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(viewer).toBeVisible();

  await page.evaluate(() => {
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.textContent = '열린 대화상자';
    document.body.appendChild(dialog);
  });
  await page.keyboard.press('g');
  await expect(goInput).toHaveCount(0);
  await page.evaluate(() => {
    document.querySelector('[role="dialog"]')?.remove();
  });

  await page.evaluate(() => {
    const input = document.createElement('input');
    input.id = 'other-input';
    document.body.appendChild(input);
    input.focus();
  });
  await page.keyboard.press('g');
  await expect(goInput).toHaveCount(0);
  await page.evaluate(() => {
    document.getElementById('other-input')?.remove();
  });

  await page.keyboard.press('g');
  await expect(goInput).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(goInput).toHaveCount(0);

  await page.keyboard.press('ArrowRight');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('2 / 12');
  await page.keyboard.press('End');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('12 / 12');
});
