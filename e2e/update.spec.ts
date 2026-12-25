import { expect, test, type Page } from '@playwright/test';
import { openSettingsFromMenu } from './floating-menu';

const UPDATE = { version: '0.2.0', notes: '새 버전 기능' };

async function setupFake(page: Page, config: unknown) {
  await page.addInitScript((value) => {
    (window as unknown as { __DOLEUN_FAKE__?: unknown }).__DOLEUN_FAKE__ = value;
  }, config);
  await page.goto('/');
  await expect(page.locator('.app')).toBeVisible();
}

async function fakeCounter(page: Page, name: string): Promise<number> {
  return page.evaluate(
    (key) =>
      (window as unknown as Record<string, number | undefined>)[key] ?? 0,
    name,
  );
}

async function fakeRestarted(page: Page): Promise<boolean> {
  return page.evaluate(
    () =>
      (window as unknown as { __DOLEUN_FAKE_RESTARTED__?: boolean })
        .__DOLEUN_FAKE_RESTARTED__ ?? false,
  );
}

test('자동 업데이트가 켜져 있으면 새 버전 배너를 보여 주고 설치하면 재시작한다', async ({
  page,
}) => {
  await setupFake(page, { update: { available: UPDATE } });

  await expect(page.getByText('새 버전 0.2.0이 있습니다.')).toBeVisible();
  await expect(page.getByText('새 버전 기능')).toBeVisible();
  const installButton = page.getByRole('button', { name: '새 버전 설치' });
  await expect(installButton).toBeVisible();

  await installButton.click();

  await expect.poll(() => fakeCounter(page, '__DOLEUN_FAKE_UPDATE_INSTALLS__')).toBe(1);
  await expect.poll(() => fakeRestarted(page)).toBe(true);
  await expect(page.getByRole('button', { name: '새 버전 설치' })).toHaveCount(0);
});

test('새 버전 확인에 실패하면 한국어 오류를 보여 주고 앱을 계속 쓸 수 있다', async ({
  page,
}) => {
  const message =
    '새 버전을 확인하지 못했습니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.';
  await setupFake(page, { update: { checkError: message } });

  await expect(page.getByRole('alert')).toHaveText(message);
  await expect(page.getByRole('button', { name: '압축 파일 열기' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'ZIP으로 압축하기' })).toBeEnabled();
  await expect(page.getByRole('button', { name: '새 버전 설치' })).toHaveCount(0);
});

test('새 버전 설치에 실패하면 한국어 오류를 보여 주고 다시 시도할 수 있다', async ({
  page,
}) => {
  const message = '업데이트 파일의 서명을 확인하지 못했습니다. 설치를 중단했습니다.';
  await setupFake(page, {
    update: { available: UPDATE, installError: message },
  });

  const installButton = page.getByRole('button', { name: '새 버전 설치' });
  await installButton.click();

  await expect(page.getByRole('alert')).toHaveText(message);
  await expect(installButton).toBeEnabled();
  await expect(page.getByRole('button', { name: '압축 파일 열기' })).toBeEnabled();
  expect(await fakeCounter(page, '__DOLEUN_FAKE_UPDATE_INSTALLS__')).toBe(1);
  expect(await fakeRestarted(page)).toBe(false);

  await page.evaluate(() => {
    const fake = (window as unknown as {
      __DOLEUN_FAKE__?: { update?: { installError?: string } };
    }).__DOLEUN_FAKE__;
    if (fake?.update) delete fake.update.installError;
  });
  await installButton.click();
  await expect.poll(() => fakeCounter(page, '__DOLEUN_FAKE_UPDATE_INSTALLS__')).toBe(2);
  await expect.poll(() => fakeRestarted(page)).toBe(true);
});

test('새 버전 설치 중에는 설치 중으로 바뀌고 다시 누를 수 없다', async ({ page }) => {
  await setupFake(page, {
    update: { available: UPDATE, installDelayMs: 400 },
  });

  await page.getByRole('button', { name: '새 버전 설치' }).click();

  const installing = page.getByRole('button', { name: '설치 중…' });
  await expect(installing).toBeVisible();
  await expect(installing).toBeDisabled();
  await expect.poll(() => fakeCounter(page, '__DOLEUN_FAKE_UPDATE_INSTALLS__')).toBe(1);
  await expect(page.getByRole('button', { name: '새 버전 설치' })).toHaveCount(0);
});

test('설정에서 자동 업데이트 확인을 끄면 저장되고 다음 시작에는 확인하지 않는다', async ({
  page,
}) => {
  await setupFake(page, { update: { available: UPDATE } });
  await expect(page.getByRole('button', { name: '새 버전 설치' })).toBeVisible();

  await openSettingsFromMenu(page);
  const toggle = page.getByRole('checkbox', { name: '자동 업데이트 확인' });
  await expect(toggle).toBeChecked();

  await toggle.uncheck();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const saved = localStorage.getItem('doleun-zip.settings');
        return saved ? JSON.parse(saved).autoUpdate : null;
      }),
    )
    .toBe(false);
  await expect(page.getByRole('button', { name: '새 버전 설치' })).toHaveCount(0);

  await page.reload();
  await expect(page.locator('.app')).toBeVisible();
  await expect(page.getByRole('button', { name: '새 버전 설치' })).toHaveCount(0);
  expect(await fakeCounter(page, '__DOLEUN_FAKE_UPDATE_CHECKS__')).toBe(0);

  await openSettingsFromMenu(page);
  const toggleAfterReload = page.getByRole('checkbox', { name: '자동 업데이트 확인' });
  await expect(toggleAfterReload).not.toBeChecked();

  await toggleAfterReload.check();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const saved = localStorage.getItem('doleun-zip.settings');
        return saved ? JSON.parse(saved).autoUpdate : null;
      }),
    )
    .toBe(true);
  await expect(page.getByRole('button', { name: '새 버전 설치' })).toBeVisible();
  await expect.poll(() => fakeCounter(page, '__DOLEUN_FAKE_UPDATE_CHECKS__')).toBeGreaterThan(0);
});
