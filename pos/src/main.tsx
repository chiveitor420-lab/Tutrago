import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { Panel } from './screens/Panel';
import { Pedir } from './screens/Pedir';
import { AppProvider } from './state';
import './theme.css';
import './app.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {location.pathname.startsWith('/pedir') ? (
      <Pedir />
    ) : location.pathname.startsWith('/panel') ? (
      <Panel />
    ) : (
      <AppProvider>
        <App />
      </AppProvider>
    )}
  </StrictMode>
);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}

// evitar cierre accidental de la pestaña en plena noche
window.addEventListener('beforeunload', (e) => {
  if (location.pathname === '/' && localStorage.getItem('tt-session-user')) {
    e.preventDefault();
  }
});
