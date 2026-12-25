import type { Page } from '@playwright/test';

export async function openTitlebarMenu(page: Page) {
  await page.getByRole('button', { name: '메뉴' }).click();
}

export async function openSettingsFromMenu(page: Page) {
  await openTitlebarMenu(page);
  await page.getByRole('menuitem', { name: '설정' }).click();
}

export async function toggleThemeFromMenu(page: Page, dark: boolean) {
  await openTitlebarMenu(page);
  await page
    .getByRole('menuitem', { name: dark ? '라이트 모드로 전환' : '다크 모드로 전환' })
    .click();
}
