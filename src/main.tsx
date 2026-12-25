import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ProgressWindow } from './ProgressWindow';
import { createFakeGateway } from './fakeGateway';
import { createTauriGateway } from './tauriGateway';
import type { Gateway, LaunchRequest } from './contract';
import { DEFAULT_SETTINGS } from './settings';
import { applyThemePreference, readLegacyThemePreference } from './theme';
import './styles.css';

function resolveGateway(): Gateway {
  if (import.meta.env.VITE_FAKE_BACKEND === '1') {
    return createFakeGateway(window.__DOLEUN_FAKE__);
  }
  return createTauriGateway();
}

async function start() {
  const gateway = resolveGateway();
  let settings = DEFAULT_SETTINGS;
  let loaded = false;
  try {
    settings = await gateway.getSettings();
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
      settings = await gateway.saveSettings(settings);
    } catch {
      // 저장하지 못해도 이번 실행에는 옮겨 온 테마를 적용한다.
    }
  }
  let progressMode = false;
  try {
    progressMode = await gateway.isProgressWindow();
  } catch {
    // 창 종류를 확인하지 못하면 일반 화면으로 연다.
  }
  let progressRequest: LaunchRequest | null = null;
  if (progressMode) {
    try {
      progressRequest = await gateway.getProgressRequest();
    } catch {
      // 진행 창 요청을 읽지 못하면 진행 창 안에 오류를 보여 준다.
    }
  }
  applyThemePreference(settings.theme);
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      {progressMode ? (
        <ProgressWindow
          gateway={gateway}
          request={progressRequest}
          initialSettings={settings}
        />
      ) : (
        <App gateway={gateway} initialSettings={settings} />
      )}
    </StrictMode>,
  );
}

void start();
