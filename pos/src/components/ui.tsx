import { useEffect, useState, type ReactNode } from 'react';
import { Cloud, CloudOff, Delete, LogOut, Printer, Wifi, WifiOff, X } from 'lucide-react';
import { money, parseMoney } from '../lib/format';
import { useApp, type View } from '../state';

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="btn ghost small" onClick={onClose} aria-label="Cerrar">
            <X className="ic" size={18} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function PinPad({ onSubmit, error, length = 4 }: { onSubmit: (pin: string) => void; error?: string; length?: number }) {
  const [pin, setPin] = useState('');
  useEffect(() => {
    if (error) setPin('');
  }, [error]);
  const add = (d: string) => {
    const next = (pin + d).slice(0, 8);
    if (next.length === length) {
      setPin(''); // se limpia en el acto: el próximo intento arranca de cero
      onSubmit(next);
    } else setPin(next);
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return; // escribiendo en otro campo (ej. nombre)
      if (/^\d$/.test(e.key)) add(e.key);
      else if (e.key === 'Backspace') setPin((p) => p.slice(0, -1));
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });
  return (
    <div className="pinpad">
      <div className={`pin-dots ${error ? 'shake' : ''}`} data-testid="pin-dots">
        {Array.from({ length }).map((_, i) => (
          <span key={i} className={i < pin.length ? 'on' : ''} />
        ))}
      </div>
      {error && <div className="pin-error">{error}</div>}
      <div className="pin-grid">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
          <button key={d} className="btn pin-key" onClick={() => add(d)}>
            {d}
          </button>
        ))}
        <button className="btn pin-key ghost" onClick={() => setPin('')}>
          C
        </button>
        <button className="btn pin-key" onClick={() => add('0')}>
          0
        </button>
        <button className="btn pin-key ghost" onClick={() => setPin((p) => p.slice(0, -1))}>
          <Delete className="ic" size={22} strokeWidth={1.75} />
        </button>
      </div>
    </div>
  );
}

/** Input de plata grande, acepta "12.500" o "12500". */
export function MoneyInput({
  value,
  onChange,
  label,
  autoFocus,
  testId,
}: {
  value: number | null;
  onChange: (n: number | null) => void;
  label: string;
  autoFocus?: boolean;
  testId?: string;
}) {
  const [txt, setTxt] = useState(value === null ? '' : String(value));
  useEffect(() => {
    if (value === null) setTxt('');
  }, [value]);
  return (
    <label className="field money-field">
      <span>{label}</span>
      <div className="money-wrap">
        <b>$</b>
        <input
          data-testid={testId}
          inputMode="numeric"
          autoFocus={autoFocus}
          value={txt}
          placeholder="0"
          onChange={(e) => {
            const raw = e.target.value.replace(/[^\d]/g, '');
            setTxt(raw ? Number(raw).toLocaleString('es-AR') : '');
            const n = parseMoney(raw);
            onChange(Number.isFinite(n) ? n : null);
          }}
        />
      </div>
    </label>
  );
}

export function Toasts() {
  const { toasts, dismiss } = useApp();
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`} data-testid={`toast-${t.kind}`}>
          <span>{t.text}</span>
          {t.action && (
            <button
              className="btn small"
              onClick={() => {
                t.action!.run();
                dismiss(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
          <button className="btn ghost small" onClick={() => dismiss(t.id)} aria-label="Cerrar aviso">
            <X className="ic" size={16} />
          </button>
        </div>
      ))}
    </div>
  );
}

export function TopBar() {
  const { settings, user, shift, view, setView, logout, printerState, online, nextTicket, cloud, syncCloud } = useApp();
  const tabs = [
    { id: 'pos', label: 'Vender' },
    { id: 'caja', label: 'Caja' },
    { id: 'stock', label: 'Stock' },
    { id: 'carta', label: 'Carta' },
    { id: 'cortesias', label: 'Cortesías', admin: true },
    { id: 'ajustes', label: 'Ajustes' },
  ].filter((t) => !t.admin || user?.role === 'admin') as { id: View; label: string; admin?: boolean }[];
  return (
    <header className="topbar">
      <div className="brand">
        <span className="logo">TuTrago</span>
        <span className="event">{settings.eventName}</span>
      </div>
      <nav className="tabs">
        {tabs.map((t) => (
          <button key={t.id} className={`tab ${view === t.id ? 'active' : ''}`} onClick={() => setView(t.id)} data-testid={`tab-${t.id}`}>
            {t.label}
          </button>
        ))}
      </nav>
      <div className="status">
        <span className="pill hide-sm" title="Próximo ticket">
          Próx. #{settings.deviceCode ? `${settings.deviceCode}-` : ''}
          {nextTicket.toString().padStart(4, '0')}
        </span>
        <span className={`pill ${shift ? 'ok' : 'warn'}`}>
          {shift ? (
            <span>
              <span className="pill-txt">Caja </span>#{shift.number}
              <span className="pill-txt"> abierta</span>
            </span>
          ) : (
            'Caja cerrada'
          )}
        </span>
        <button
          className={`pill btnpill ${printerState.connected && !printerState.error ? 'ok' : 'bad'}`}
          onClick={() => setView('ajustes')}
          title={printerState.error ?? printerState.name ?? 'Sin impresora'}
          data-testid="printer-pill"
        >
          <Printer className="ic" size={14} />
          <span className="pill-txt">{printerState.busy ? 'Imprimiendo…' : printerState.connected && !printerState.error ? 'OK' : 'Revisar'}</span>
        </button>
        {settings.cloudEnabled && (
          <button
            className={`pill btnpill ${cloud.state === 'error' ? 'warn' : cloud.pending ? '' : 'ok'}`}
            onClick={() => syncCloud()}
            title={(cloud.error ? cloud.error + ' · ' : '') + 'Tocá para sincronizar ahora'}
            data-testid="cloud-pill"
          >
            {cloud.state === 'error' ? <CloudOff className="ic" size={14} /> : <Cloud className="ic" size={14} />}
            <span className="pill-txt">{cloud.state === 'error' ? `sin nube · ${cloud.pending} pend.` : cloud.pending ? `${cloud.pending} pend.` : 'OK'}</span>
          </button>
        )}
        <span className={`pill hide-sm ${online ? '' : 'warn'}`} title="La app funciona sin Internet">
          {online ? <Wifi className="ic" size={14} /> : <WifiOff className="ic" size={14} />}
          {online ? 'Online' : 'Sin red · OK'}
        </span>
        <button className="pill btnpill" onClick={logout} title="Cerrar sesión" data-testid="logout">
          <span className="pill-txt">{user?.name}</span>
          <LogOut className="ic" size={14} />
        </button>
      </div>
    </header>
  );
}

export function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div className={`stat ${tone ?? ''}`}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}

export const m = money;
