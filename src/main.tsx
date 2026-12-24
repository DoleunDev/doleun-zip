import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { createFakeGateway } from './fakeGateway';
import { createTauriGateway } from './tauriGateway';
import type { Gateway } from './contract';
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
  applyThemePreference(settings.theme);
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App gateway={gateway} initialSettings={settings} />
    </StrictMode>,
  );
}

void start();
