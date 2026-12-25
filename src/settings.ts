import type {
  AppSettings,
  CompletionAction,
  DoublePageDirection,
  ThemePreference,
} from './contract';

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'system',
  completionAction: 'show_completion',
  doublePageDirection: 'left_to_right',
  fileAssociation: true,
  autoUpdate: true,
};

export const THEME_OPTIONS: { value: ThemePreference; label: string }[] = [
  { value: 'system', label: '시스템 따라가기' },
  { value: 'light', label: '라이트' },
  { value: 'dark', label: '다크' },
];

export const COMPLETION_OPTIONS: { value: CompletionAction; label: string }[] = [
  { value: 'show_completion', label: '완료 화면' },
  { value: 'open_folder', label: '폴더 자동 열기' },
  { value: 'close_silently', label: '조용히 닫기' },
];

export const DOUBLE_PAGE_DIRECTION_OPTIONS: {
  value: DoublePageDirection;
  label: string;
}[] = [
  { value: 'left_to_right', label: '왼쪽 → 오른쪽' },
  { value: 'right_to_left', label: '오른쪽 → 왼쪽 (일본 만화)' },
];

function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark';
}

function isCompletionAction(value: unknown): value is CompletionAction {
  return value === 'show_completion' || value === 'open_folder' || value === 'close_silently';
}

function isDoublePageDirection(value: unknown): value is DoublePageDirection {
  return value === 'left_to_right' || value === 'right_to_left';
}

export function normalizeSettings(value: unknown): AppSettings {
  if (typeof value !== 'object' || value === null) return { ...DEFAULT_SETTINGS };
  const candidate = value as {
    theme?: unknown;
    completionAction?: unknown;
    doublePageDirection?: unknown;
    fileAssociation?: unknown;
    autoUpdate?: unknown;
  };
  return {
    theme: isThemePreference(candidate.theme) ? candidate.theme : DEFAULT_SETTINGS.theme,
    completionAction: isCompletionAction(candidate.completionAction)
      ? candidate.completionAction
      : DEFAULT_SETTINGS.completionAction,
    doublePageDirection: isDoublePageDirection(candidate.doublePageDirection)
      ? candidate.doublePageDirection
      : DEFAULT_SETTINGS.doublePageDirection,
    fileAssociation:
      typeof candidate.fileAssociation === 'boolean'
        ? candidate.fileAssociation
        : DEFAULT_SETTINGS.fileAssociation,
    autoUpdate:
      typeof candidate.autoUpdate === 'boolean'
        ? candidate.autoUpdate
        : DEFAULT_SETTINGS.autoUpdate,
  };
}
