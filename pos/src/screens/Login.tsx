import { useState } from 'react';
import { ArrowLeft, ChevronRight } from 'lucide-react';
import { PinPad } from '../components/ui';
import { ORGANIZERS } from '../lib/voyant';
import { useApp } from '../state';
import type { User } from '../lib/types';

export function Login() {
  const { users, settings, login, feedback } = useApp();
  const [sel, setSel] = useState<User | null>(users.length === 1 ? users[0] : null);
  const [error, setError] = useState<string>();
  return (
    <div className="login">
      <div className="login-card">
        <div className="login-brand">
          <span className="logo big">TuTrago</span>
          <h1 data-testid="event-name">{settings.eventName}</h1>
          <p>{settings.eventSubtitle}</p>
        </div>
        {!sel ? (
          <div className="user-list">
            <p className="muted">¿Quién opera?</p>
            {users
              .slice()
              .sort((a, b) => (a.role === b.role ? a.name.localeCompare(b.name) : a.role === 'cajero' ? -1 : 1))
              .map((u) => (
                <button key={u.id} className={`btn user-btn ${u.role}`} onClick={() => setSel(u)} data-testid={`user-${u.id}`}>
                  <span>
                    <b>{u.name}</b>
                    <small>{u.role === 'admin' ? 'Admin / Organizador' : 'Cajero / Barra'}</small>
                    {u.role === 'admin' && (
                      <small className="muted">Sólo {ORGANIZERS.slice(0, -1).join(', ')} y {ORGANIZERS[ORGANIZERS.length - 1]}</small>
                    )}
                  </span>
                  <ChevronRight className="ic" size={18} />
                </button>
              ))}
          </div>
        ) : (
          <div className="pin-step">
            <button className="btn ghost" onClick={() => (setSel(null), setError(undefined))}>
              <ArrowLeft className="ic" size={16} />
              {sel.name}
            </button>
            <PinPad
              length={sel.pin.length}
              error={error}
              onSubmit={(pin) => {
                if (pin === sel.pin) {
                  feedback(true);
                  login(sel);
                } else {
                  feedback(false);
                  setError('PIN incorrecto');
                }
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}
