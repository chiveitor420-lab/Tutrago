import { Toasts, TopBar } from './components/ui';
import { Ajustes } from './screens/Ajustes';
import { Caja } from './screens/Caja';
import { Carta } from './screens/Carta';
import { Login } from './screens/Login';
import { Pos } from './screens/Pos';
import { useApp } from './state';

export function App() {
  const { ready, user, view } = useApp();
  if (!ready) return <div className="center-screen muted">Cargando…</div>;
  return (
    <>
      {!user ? (
        <Login />
      ) : (
        <div className="app">
          <TopBar />
          <main className="main">
            {view === 'pos' && <Pos />}
            {view === 'caja' && <Caja />}
            {view === 'carta' && <Carta />}
            {view === 'ajustes' && <Ajustes />}
          </main>
        </div>
      )}
      <Toasts />
    </>
  );
}
