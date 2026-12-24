import type { ThemePreference } from './contract';

export type Theme = 'light' | 'dark';

const THEME_KEY = 'doleun-zip.theme';
const PREFERENCE_KEY = 'doleun-zip.theme-preference';

export function systemTheme(): Theme {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 'light';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function resolveTheme(preference: ThemePreference): Theme {
  if (preference === 'system') return systemTheme();
  return preference;
}

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
}

function writeThemeCache(preference: ThemePreference, resolved: Theme): void {
  try {
    window.localStorage.setItem(PREFERENCE_KEY, preference);
    window.localStorage.setItem(THEME_KEY, resolved);
  } catch {
    // 저장소를 쓸 수 없어도 이번 실행에는 적용한다.
  }
}

export function applyThemePreference(preference: ThemePreference): Theme {
  const resolved = resolveTheme(preference);
  applyTheme(resolved);
  writeThemeCache(preference, resolved);
  return resolved;
}

/// 설정 저장소가 생기기 전 버전의 테마 선택을 한 번만 옮겨 온다.
export function readLegacyThemePreference(): ThemePreference | null {
  try {
    if (window.localStorage.getItem(PREFERENCE_KEY) !== null) return null;
    const saved = window.localStorage.getItem(THEME_KEY);
    return saved === 'light' || saved === 'dark' ? saved : null;
  } catch {
    return null;
  }
}
