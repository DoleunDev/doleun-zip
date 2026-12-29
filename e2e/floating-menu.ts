import type { Page } from '@playwright/test';

export async function openTitlebarMenu(page: Page) {
  await page.getByRole('button', { name: '메뉴' }).click();
}

export async function openSettingsFromMenu(page: Page) {
  await openTitlebarMenu(page);
  await page.getByRole('menuitem', { name: '설정' }).click();
}

export async function openShortcutsFromMenu(page: Page) {
  await openTitlebarMenu(page);
  await page.getByRole('menuitem', { name: '단축키' }).click();
  const dialog = page.getByRole('dialog', { name: '단축키' });
  await dialog.waitFor();
  return dialog;
}
