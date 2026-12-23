import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { createFakeGateway } from './fakeGateway';
import { createTauriGateway } from './tauriGateway';
import type { Gateway } from './contract';
import './styles.css';

function resolveGateway(): Gateway {
  if (import.meta.env.VITE_FAKE_BACKEND === '1') {
    return createFakeGateway(window.__DOLEUN_FAKE__);
  }
  return createTauriGateway();
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App gateway={resolveGateway()} />
  </StrictMode>,
);
