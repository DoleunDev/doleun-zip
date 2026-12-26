import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { BootLoading } from './LoadingScreen';
import { ProgressWindow } from './ProgressWindow';
import { createFakeGateway } from './fakeGateway';
import { createTauriGateway } from './tauriGateway';
import type { AppSettings, Gateway, LaunchRequest } from './contract';
import { DEFAULT_SETTINGS, loadInitialSettings } from './settings';
import { applyThemePreference } from './theme';
import './styles.css';

function resolveGateway(): Gateway {
  if (import.meta.env.VITE_FAKE_BACKEND === '1') {
    return createFakeGateway(window.__DOLEUN_FAKE__);
  }
  return createTauriGateway();
}

type BootState =
  | { kind: 'boot' }
  | { kind: 'progress-boot' }
  | { kind: 'main' }
  | { kind: 'progress'; request: LaunchRequest | null; settings: AppSettings };

interface BootProps {
  gateway: Gateway;
  settingsPromise: Promise<AppSettings>;
  progressPromise: Promise<boolean>;
}

function Boot({ gateway, settingsPromise, progressPromise }: BootProps) {
  const [state, setState] = useState<BootState>({ kind: 'boot' });

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let progressMode = false;
      try {
        progressMode = await progressPromise;
      } catch {
        // 창 종류를 확인하지 못하면 일반 화면으로 연다.
      }
      if (cancelled) return;
      if (!progressMode) {
        setState({ kind: 'main' });
        return;
      }
      setState({ kind: 'progress-boot' });
      const [request, settings] = await Promise.all([
        gateway.getProgressRequest().catch(() => null),
        settingsPromise,
      ]);
      if (cancelled) return;
      setState({ kind: 'progress', request, settings });
    })();
    return () => {
      cancelled = true;
    };
  }, [gateway, progressPromise, settingsPromise]);

  useEffect(() => {
    if (state.kind !== 'boot' && state.kind !== 'progress-boot') return undefined;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      void gateway.closeWindow().catch(() => undefined);
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [gateway, state.kind]);

  if (state.kind === 'main') {
    return <App gateway={gateway} settingsPromise={settingsPromise} />;
  }
  if (state.kind === 'progress') {
    return (
      <ProgressWindow
        gateway={gateway}
        request={state.request}
        initialSettings={state.settings}
      />
    );
  }
  return <BootLoading progressWindow={state.kind === 'progress-boot'} />;
}

function start() {
  const gateway = resolveGateway();
  const settingsPromise = loadInitialSettings(gateway)
    .catch(() => ({ ...DEFAULT_SETTINGS }))
    .then((settings) => {
      applyThemePreference(settings.theme);
      return settings;
    });
  const progressPromise = gateway.isProgressWindow().catch(() => false);
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <Boot gateway={gateway} settingsPromise={settingsPromise} progressPromise={progressPromise} />
    </StrictMode>,
  );
}

start();
