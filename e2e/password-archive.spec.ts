import { expect, test, type Page } from '@playwright/test';

const entries = [{ path: 'secret.txt', isDir: false, size: 12 }];

type ExtractRequestRecord = { destination: string; entries: string[] | null; password?: string | null };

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

for (const extension of ['zip', '7z', 'rar'] as const) {
  const format = extension.toUpperCase();

  test(`목록 열기에서 비밀번호를 묻고 틀리면 다시 입력할 수 있다 (${format})`, async ({ page }) => {
    const archivePath = `C:\\Users\\tester\\Downloads\\비밀.${extension}`;
    const archiveName = `비밀.${extension}`;
    await setupFake(page, {
      pick: archivePath,
      archives: {
        [archivePath]: { entries, password: 'secret' },
      },
    });

    await page.getByRole('button', { name: '압축 파일 열기' }).click();

    const dialog = page.getByRole('dialog', { name: '비밀번호가 필요합니다' });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('비밀번호').fill('wrong');
    await dialog.getByRole('button', { name: '확인' }).click();

    await expect(dialog.getByRole('alert')).toHaveText(
      '비밀번호가 올바르지 않습니다. 다시 입력해 주세요.',
    );
    await expect(dialog.getByLabel('비밀번호')).toHaveValue('');

    await dialog.getByLabel('비밀번호').fill('secret');
    await dialog.getByRole('button', { name: '확인' }).click();

    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('heading', { name: archiveName })).toBeVisible();
    await expect(page.getByRole('button', { name: 'secret.txt', exact: true })).toBeVisible();

    await page.getByRole('button', { name: '전체 풀기' }).click();
    await expect(page.getByRole('heading', { name: '풀기 완료' })).toBeVisible();

    const requests = await extractRequests(page);
    expect(requests).toHaveLength(1);
    expect(requests[0].password).toBe('secret');
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('secret');
  });

  test(`풀기 중 비밀번호가 필요하면 입력창을 띄우고 틀리면 다시 입력할 수 있다 (${format})`, async ({
    page,
  }) => {
    const archivePath = `C:\\Users\\tester\\Downloads\\비밀추출.${extension}`;
    const archiveName = `비밀추출.${extension}`;
    await setupFake(page, {
      pick: archivePath,
      archives: {
        [archivePath]: { entries, password: 'secret', passwordRequiredForList: false },
      },
    });

    await page.getByRole('button', { name: '압축 파일 열기' }).click();
    await expect(page.getByRole('heading', { name: archiveName })).toBeVisible();

    await page.getByRole('button', { name: '전체 풀기' }).click();

    const dialog = page.getByRole('dialog', { name: '비밀번호가 필요합니다' });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('비밀번호').fill('wrong');
    await dialog.getByRole('button', { name: '확인' }).click();
    await expect(dialog.getByRole('alert')).toHaveText(
      '비밀번호가 올바르지 않습니다. 다시 입력해 주세요.',
    );

    await dialog.getByLabel('비밀번호').fill('secret');
    await dialog.getByRole('button', { name: '확인' }).click();

    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('heading', { name: '풀기 완료' })).toBeVisible();

    const requests = await extractRequests(page);
    expect(requests).toHaveLength(3);
    expect(requests[0].password).toBeNull();
    expect(requests[1].password).toBe('wrong');
    expect(requests[2].password).toBe('secret');
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('secret');
  });
}

test('손상된 파일 오류는 비밀번호 오류와 다른 한국어 메시지로 표시된다', async ({ page }) => {
  const brokenPath = 'C:\\Users\\tester\\Downloads\\broken.7z';
  await setupFake(page, {
    pick: brokenPath,
    archives: {
      [brokenPath]: {
        error: { code: 'corrupt_archive', message: '손상되었거나 지원하는 압축 형식이 아닙니다.' },
      },
    },
  });

  await page.getByRole('button', { name: '압축 파일 열기' }).click();

  await expect(page.getByRole('alert')).toHaveText('손상되었거나 지원하는 압축 형식이 아닙니다.');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('비밀번호가 올바르지 않습니다. 다시 입력해 주세요.')).toHaveCount(0);
});
