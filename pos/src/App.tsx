import { Toasts, TopBar } from './components/ui';
import { Ajustes } from './screens/Ajustes';
import { Caja } from './screens/Caja';
import { Carta } from './screens/Carta';
import { Cortesias } from './screens/Cortesias';
import { Login } from './screens/Login';
import { Pos } from './screens/Pos';
import { Stock } from './screens/Stock';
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
          <main className={`main view-${view}`}>
            {view === 'pos' && <Pos />}
            {view === 'caja' && <Caja />}
            {view === 'stock' && <Stock />}
            {view === 'carta' && <Carta />}
            {view === 'cortesias' && (user.role === 'admin' ? <Cortesias /> : <p className="muted center">Sólo administradores.</p>)}
            {view === 'ajustes' && <Ajustes />}
          </main>
        </div>
      )}
      <Toasts />
    </>
  );
}
