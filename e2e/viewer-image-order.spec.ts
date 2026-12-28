import { expect, test, type Page } from '@playwright/test';

const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const ARCHIVE_PATH = 'C:\\Users\\tester\\Downloads\\collection.zip';

const entries = [
  { path: 'vol2', isDir: true, size: 0 },
  { path: 'vol2/1.png', isDir: false, size: 10 },
  { path: 'vol2/2.png', isDir: false, size: 10 },
  { path: 'vol2/10.png', isDir: false, size: 10 },
  { path: 'vol2/note.txt', isDir: false, size: 10 },
  { path: 'vol10', isDir: true, size: 0 },
  { path: 'vol10/1.png', isDir: false, size: 10 },
  { path: 'vol10/2.png', isDir: false, size: 10 },
  { path: 'vol10/10.png', isDir: false, size: 10 },
  { path: 'cover.png', isDir: false, size: 10 },
  { path: 'z.png', isDir: false, size: 10 },
];

const images = Object.fromEntries(
  entries
    .filter((entry) => !entry.isDir && entry.path.endsWith('.png'))
    .map((entry) => [entry.path, PNG_DATA_URL]),
);

// 전체 이미지 순서: cover.png → vol2/1,2,10 → vol10/1,2,10 → z.png
const ORDERED_NAMES = [
  'cover.png',
  '1.png',
  '2.png',
  '10.png',
  '1.png',
  '2.png',
  '10.png',
  'z.png',
];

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
  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await expect(page.getByRole('heading', { name: 'collection.zip' })).toBeVisible();
}

// 가짜 백엔드는 이미지 디코딩을 늦출 수 없어, 새 이미지의 src 반영을 늦춰 느린 디코딩을 재현한다.
async function delayImageSources(page: Page, delayMs: number) {
  await page.evaluate((delay) => {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
    const originalSetAttribute = Element.prototype.setAttribute;
    if (descriptor?.set) {
      Object.defineProperty(HTMLImageElement.prototype, 'src', {
        configurable: true,
        get() {
          return descriptor.get!.call(this);
        },
        set(value: string) {
          const image = this as HTMLImageElement;
          setTimeout(() => descriptor.set!.call(image, value), delay);
        },
      });
    }
    Element.prototype.setAttribute = function (name: string, value: string) {
      if (this instanceof HTMLImageElement && name === 'src') {
        const image = this;
        setTimeout(() => originalSetAttribute.call(image, name, value), delay);
        return;
      }
      return originalSetAttribute.call(this, name, value);
    };
  }, delayMs);
}

function loadedImageAlts() {
  return (nodes: Element[]) =>
    nodes.map((node) => {
      const image = node as HTMLImageElement;
      return image.complete && image.naturalWidth > 0 ? image.getAttribute('alt') : null;
    });
}

test('전체 이미지 순서로 폴더 경계를 넘어 넘긴다', async ({ page }) => {
  await setupFake(page);
  await page.getByRole('button', { name: 'vol2' }).dblclick();
  await page.getByRole('button', { name: '2.png' }).dblclick();

  const viewer = page.getByRole('region', { name: '내부 뷰어' });
  await expect(viewer).toBeVisible();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3 / 8');
  await expect(viewer.getByRole('img', { name: '2.png' })).toBeVisible();

  await viewer.getByRole('button', { name: '다음 이미지' }).click();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('4 / 8');
  await expect(viewer.getByRole('img', { name: '10.png' })).toBeVisible();

  await page.keyboard.press('ArrowRight');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('5 / 8');
  await expect(viewer.getByRole('img', { name: '1.png' })).toBeVisible();

  await page.keyboard.press('ArrowLeft');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('4 / 8');

  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
});

test('두 장 보기도 전체 이미지 순서로 폴더 경계를 이어 짝짓는다', async ({ page }) => {
  await setupFake(page, { settings: { defaultViewMode: 'double' } });
  await page.getByRole('button', { name: 'vol2' }).dblclick();
  await page.getByRole('button', { name: '2.png' }).dblclick();

  const viewer = page.getByRole('region', { name: '내부 뷰어' });
  await expect(viewer).toBeVisible();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3-4 / 8');
  await expect(viewer.getByRole('img', { name: '2.png' })).toBeVisible();
  await expect(viewer.getByRole('img', { name: '10.png' })).toBeVisible();

  await viewer.getByRole('button', { name: '이전 이미지' }).click();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('1-2 / 8');
  await expect(viewer.getByRole('img', { name: 'cover.png' })).toBeVisible();
  await expect(viewer.getByRole('img', { name: '1.png' })).toBeVisible();

  await viewer.getByRole('button', { name: '다음 이미지' }).click();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('3-4 / 8');
  await viewer.getByRole('button', { name: '다음 이미지' }).click();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('5-6 / 8');
  await expect(viewer.getByRole('img', { name: '1.png' })).toBeVisible();
  await viewer.getByRole('button', { name: '다음 이미지' }).click();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('7-8 / 8');
  await expect(viewer.getByRole('img', { name: '10.png' })).toBeVisible();
  await expect(viewer.getByRole('img', { name: 'z.png' })).toBeVisible();
  await expect(viewer.getByRole('button', { name: '다음 이미지' })).toBeDisabled();
});

test('세로 스크롤은 폴더 경계를 넘어 전체 이미지 순서로 보여 주고 위치를 계산한다', async ({
  page,
}) => {
  await setupFake(page, { settings: { defaultViewMode: 'vertical' } });
  await page.getByRole('button', { name: 'vol2' }).dblclick();
  await page.getByRole('button', { name: '1.png' }).dblclick();

  const viewer = page.getByRole('region', { name: '내부 뷰어' });
  await expect(viewer).toBeVisible();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('2 / 8');
  await expect(viewer.locator('.viewer-stage')).toHaveAttribute('data-mode', 'vertical');
  await expect(viewer.locator('.viewer-scroll-page')).toHaveCount(8);
  await expect
    .poll(() => viewer.locator('.viewer-scroll-page img').evaluateAll(loadedImageAlts()))
    .toEqual(ORDERED_NAMES.slice(0, 5));
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('2 / 8');

  await viewer.locator('[data-page-index="6"]').evaluate((element) => {
    element.scrollIntoView({ block: 'start' });
  });
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('7 / 8');

  await viewer.locator('[data-page-index="4"]').evaluate((element) => {
    element.scrollIntoView({ block: 'start' });
  });
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('5 / 8');

  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
});

test('이미지가 늦게 표시되어도 세로 스크롤 위치가 튀지 않는다', async ({ page }) => {
  await setupFake(page, { settings: { defaultViewMode: 'vertical' } });
  await page.getByRole('button', { name: 'vol2' }).dblclick();
  await page.getByRole('button', { name: '1.png' }).dblclick();

  const viewer = page.getByRole('region', { name: '내부 뷰어' });
  await expect(viewer).toBeVisible();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('2 / 8');
  await expect
    .poll(() => viewer.locator('.viewer-scroll-page img').evaluateAll(loadedImageAlts()))
    .toEqual(ORDERED_NAMES.slice(0, 5));

  await delayImageSources(page, 150);
  await viewer.locator('[data-page-index="6"]').evaluate((element) => {
    element.scrollIntoView({ block: 'start' });
  });
  await expect
    .poll(() =>
      viewer.locator('.viewer-scroll-page img').evaluateAll((nodes) => {
        if (nodes.length !== 5) return false;
        return nodes.every((node) => {
          const image = node as HTMLImageElement;
          return image.complete && image.naturalWidth > 0;
        });
      }),
    )
    .toBe(true);
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('7 / 8');

  await viewer.locator('[data-page-index="4"]').evaluate((element) => {
    element.scrollIntoView({ block: 'start' });
  });
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('5 / 8');
});

test('폴더 안 이미지 더블클릭·이어서 보기·읽던 위치가 전체 이미지 순서를 따른다', async ({
  page,
}) => {
  const continueButton = page.getByRole('button', { name: '이어서 보기 (8쪽)' });
  await setupFake(page);
  await page.getByRole('button', { name: 'vol10' }).dblclick();
  await page.getByRole('button', { name: '10.png' }).dblclick();

  const viewer = page.getByRole('region', { name: '내부 뷰어' });
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('7 / 8');
  await page.keyboard.press('ArrowRight');
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('8 / 8');
  await expect(viewer.getByRole('img', { name: 'z.png' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);

  await expect(continueButton).toBeVisible();
  await continueButton.click();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('8 / 8');
  await expect(viewer.getByRole('img', { name: 'z.png' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);

  await page.reload();
  await page.getByRole('button', { name: '압축 파일 열기' }).click();
  await expect(page.getByRole('heading', { name: 'collection.zip' })).toBeVisible();
  await expect(continueButton).toBeVisible();
  await continueButton.click();
  await expect(viewer.getByLabel('페이지 위치')).toHaveText('8 / 8');
  await expect(viewer.getByRole('img', { name: 'z.png' })).toBeVisible();
});
