import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { AppProvider } from './state';
import './theme.css';
import './app.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppProvider>
      <App />
    </AppProvider>
  </StrictMode>
);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}

// evitar cierre accidental de la pestaña en plena noche
window.addEventListener('beforeunload', (e) => {
  if (localStorage.getItem('tt-session-user')) {
    e.preventDefault();
  }
});
