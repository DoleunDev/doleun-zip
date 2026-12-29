import type {
  AppSettings,
  CompletionAction,
  DoublePageDirection,
  Gateway,
  ThemePreference,
  ViewerFitMode,
  ViewerMode,
} from './contract';
import { readLegacyThemePreference } from './theme';

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'system',
  completionAction: 'show_completion',
  doublePageDirection: 'left_to_right',
  defaultViewMode: 'single',
  defaultFitMode: 'height',
  openViewerFullscreen: false,
  keepZoomRotationOnPageTurn: true,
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

export const VIEWER_MODE_OPTIONS: { value: ViewerMode; label: string }[] = [
  { value: 'single', label: '한 장 보기' },
  { value: 'double', label: '두 장 보기' },
  { value: 'vertical', label: '세로 스크롤' },
];

export const VIEWER_FIT_MODE_OPTIONS: { value: ViewerFitMode; label: string }[] = [
  { value: 'width', label: '폭 맞춤' },
  { value: 'height', label: '높이 맞춤' },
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

function isViewerMode(value: unknown): value is ViewerMode {
  return value === 'single' || value === 'double' || value === 'vertical';
}

function isViewerFitMode(value: unknown): value is ViewerFitMode {
  return value === 'width' || value === 'height';
}

export async function loadInitialSettings(gateway: Gateway): Promise<AppSettings> {
  let settings = { ...DEFAULT_SETTINGS };
  let loaded = false;
  try {
    settings = normalizeSettings(await gateway.getSettings());
    loaded = true;
  } catch {
    // 설정을 읽지 못하면 기본값으로 시작한다.
  }
  const legacyTheme = readLegacyThemePreference();
  if (
    loaded &&
    legacyTheme !== null &&
    settings.theme === 'system' &&
    settings.completionAction === 'show_completion'
  ) {
    settings = { ...settings, theme: legacyTheme };
    try {
      settings = normalizeSettings(await gateway.saveSettings(settings));
    } catch {
      // 저장하지 못해도 이번 실행에는 옮겨 온 테마를 적용한다.
    }
  }
  return settings;
}

export function normalizeSettings(value: unknown): AppSettings {
  if (typeof value !== 'object' || value === null) return { ...DEFAULT_SETTINGS };
  const candidate = value as {
    theme?: unknown;
    completionAction?: unknown;
    doublePageDirection?: unknown;
    defaultViewMode?: unknown;
    defaultFitMode?: unknown;
    openViewerFullscreen?: unknown;
    keepZoomRotationOnPageTurn?: unknown;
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
    defaultViewMode: isViewerMode(candidate.defaultViewMode)
      ? candidate.defaultViewMode
      : DEFAULT_SETTINGS.defaultViewMode,
    defaultFitMode: isViewerFitMode(candidate.defaultFitMode)
      ? candidate.defaultFitMode
      : DEFAULT_SETTINGS.defaultFitMode,
    openViewerFullscreen:
      typeof candidate.openViewerFullscreen === 'boolean'
        ? candidate.openViewerFullscreen
        : DEFAULT_SETTINGS.openViewerFullscreen,
    keepZoomRotationOnPageTurn:
      typeof candidate.keepZoomRotationOnPageTurn === 'boolean'
        ? candidate.keepZoomRotationOnPageTurn
        : DEFAULT_SETTINGS.keepZoomRotationOnPageTurn,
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
