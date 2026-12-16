import { useMemo, useRef, useState } from 'react';
import { download, stamp } from '../lib/export';
import { printer, transportSupported, TRANSPORT_LABELS } from '../lib/printer';
import { receiptToText, testReceipt } from '../lib/receipt';
import { exportAll, importAll, saveUser, wipeAll } from '../lib/store';
import type { Settings, Transport, User } from '../lib/types';
import { useApp } from '../state';

export function Ajustes() {
  const { user } = useApp();
  const isAdmin = user?.role === 'admin';
  return (
    <div className="page">
      <div className="page-head">
        <h1>Ajustes</h1>
      </div>
      <PrinterSettings />
      {isAdmin && (
        <>
          <EventSettings />
          <UsersSettings />
          <DataSettings />
        </>
      )}
    </div>
  );
}

function PrinterSettings() {
  const { settings, updateSettings, printerState, printReceipt, toast, feedback } = useApp();
  const [connecting, setConnecting] = useState(false);
  const test = useMemo(() => testReceipt(settings, TRANSPORT_LABELS[settings.transport]), [settings]);

  const connect = async () => {
    setConnecting(true);
    try {
      await printer.connect(settings);
      feedback(true);
      toast({ kind: 'ok', text: `Conectada: ${printer.getState().name}` });
    } catch (e: any) {
      feedback(false);
      toast({ kind: 'error', text: e.message });
    } finally {
      setConnecting(false);
    }
  };

  const [switching, setSwitching] = useState(false);
  const setTransport = async (t: Transport) => {
    setSwitching(true);
    try {
      await printer.disconnect();
      await updateSettings({ transport: t });
      if (t === 'system') await printer.connect({ ...settings, transport: t });
    } finally {
      setSwitching(false);
    }
  };

  const num = (k: keyof Settings, v: string, min: number, max: number) => {
    const n = parseInt(v, 10);
    if (Number.isFinite(n)) updateSettings({ [k]: Math.min(max, Math.max(min, n)) } as Partial<Settings>);
  };

  return (
    <div className="card">
      <h2>Impresora térmica</h2>
      <div className="printer-status">
        <span className={`dot ${printerState.connected && !printerState.error ? 'ok' : 'bad'}`} />
        <b data-testid="printer-status">{printerState.connected ? printerState.name : 'Sin conectar'}</b>
        {printerState.error && <span className="bad"> · {printerState.error}</span>}
      </div>
      <div className="two-col">
        <div>
          <div className="field">
            <span>Conexión</span>
            <div className="transport-list">
              {(Object.keys(TRANSPORT_LABELS) as Transport[]).map((t) => (
                <button
                  key={t}
                  className={`btn transport ${settings.transport === t ? 'active' : ''}`}
                  disabled={!transportSupported(t)}
                  onClick={() => setTransport(t)}
                  data-testid={`transport-${t}`}
                >
                  {TRANSPORT_LABELS[t]}
                  {!transportSupported(t) && <small> (no soportado en este navegador)</small>}
                </button>
              ))}
            </div>
          </div>
          <div className="actions">
            <button className="btn primary big" onClick={connect} disabled={connecting || switching} data-testid="printer-connect">
              {settings.transport === 'system' ? 'Usar navegador' : 'Conectar impresora'}
            </button>
            <button className="btn accent huge" onClick={() => printReceipt(test)} disabled={switching} data-testid="print-test">
              🖨 Imprimir ticket de prueba
            </button>
          </div>
          <div className="form-grid">
            <label className="field">
              <span>Papel</span>
              <select
                value={settings.paperWidth}
                onChange={(e) => {
                  const w = Number(e.target.value) as 58 | 80;
                  updateSettings({ paperWidth: w, columns: w === 58 ? 32 : 48 });
                }}
                data-testid="paper-width"
              >
                <option value={58}>58 mm (32 columnas)</option>
                <option value={80}>80 mm (48 columnas)</option>
              </select>
            </label>
            <label className="field">
              <span>Columnas por línea</span>
              <input type="number" value={settings.columns} onChange={(e) => num('columns', e.target.value, 24, 64)} />
            </label>
            <label className="field">
              <span>Avance de papel al final (líneas)</span>
              <input type="number" value={settings.feedLines} onChange={(e) => num('feedLines', e.target.value, 0, 12)} />
            </label>
            {settings.transport === 'serial' && (
              <label className="field">
                <span>Baudios (serie)</span>
                <select value={settings.baudRate} onChange={(e) => updateSettings({ baudRate: Number(e.target.value) })}>
                  {[9600, 19200, 38400, 57600, 115200].map((b) => (
                    <option key={b}>{b}</option>
                  ))}
                </select>
              </label>
            )}
            {settings.transport === 'bridge' && (
              <label className="field">
                <span>URL del bridge</span>
                <input value={settings.bridgeUrl} onChange={(e) => updateSettings({ bridgeUrl: e.target.value })} />
              </label>
            )}
          </div>
          <label className="check">
            <input type="checkbox" checked={settings.autoPrint} onChange={(e) => updateSettings({ autoPrint: e.target.checked })} />
            Imprimir comanda automáticamente al cobrar
          </label>
          <label className="check">
            <input type="checkbox" checked={settings.cut} onChange={(e) => updateSettings({ cut: e.target.checked })} />
            La impresora tiene guillotina (enviar corte)
          </label>
          <details className="help">
            <summary>¿Qué conexión elijo?</summary>
            <ul>
              <li>
                <b>Bluetooth BLE</b>: comanderas portátiles chinas (PT-210, MTP-II, Goojprt…). Chrome en Android o notebook. Encendé la impresora y tocá
                Conectar.
              </li>
              <li>
                <b>Serie / Bluetooth clásico</b>: impresora Bluetooth emparejada en Windows/Mac (crea un puerto COM) o USB que aparece como puerto serie.
              </li>
              <li>
                <b>USB directo</b>: impresora USB en Chrome. En Windows suele necesitar driver WinUSB (Zadig); en Linux <code>sudo rmmod usblp</code>.
              </li>
              <li>
                <b>Navegador</b>: siempre funciona si la impresora está instalada en el sistema. Elegí tamaño de papel 58 mm, márgenes "Ninguno". Para
                imprimir sin diálogo abrí Chrome con <code>--kiosk-printing</code>.
              </li>
              <li>
                <b>Bridge local</b>: <code>npm run bridge</code> en la notebook (impresora USB en /dev/usb/lp0 o de red IP:9100).
              </li>
            </ul>
          </details>
        </div>
        <div>
          <div className="field">
            <span>Vista previa ({settings.columns} columnas)</span>
          </div>
          <pre className="receipt-preview" data-testid="test-preview" style={{ width: `calc(${settings.columns}ch + 28px)` }}>
            {receiptToText(test)}
          </pre>
        </div>
      </div>
    </div>
  );
}

function EventSettings() {
  const { settings, updateSettings } = useApp();
  const text = (k: keyof Settings, label: string) => (
    <label className="field">
      <span>{label}</span>
      <input value={String(settings[k] ?? '')} onChange={(e) => updateSettings({ [k]: e.target.value } as Partial<Settings>)} />
    </label>
  );
  return (
    <div className="card">
      <h2>Evento y operación</h2>
      <div className="form-grid">
        {text('eventName', 'Nombre del evento')}
        {text('eventSubtitle', 'Subtítulo (sale en el ticket)')}
        {text('barName', 'Barra / puesto')}
        {text('ticketFooter', 'Pie del ticket')}
      </div>
      <label className="check">
        <input type="checkbox" checked={settings.blindCount} onChange={(e) => updateSettings({ blindCount: e.target.checked })} data-testid="blind-toggle" />
        Arqueo ciego para cajeros (no ven totales esperados hasta cerrar)
      </label>
      <label className="check">
        <input type="checkbox" checked={settings.voidNeedsAdminPin} onChange={(e) => updateSettings({ voidNeedsAdminPin: e.target.checked })} />
        Anular venta requiere PIN de admin
      </label>
      <label className="check">
        <input type="checkbox" checked={settings.sound} onChange={(e) => updateSettings({ sound: e.target.checked })} />
        Sonido y vibración al cobrar
      </label>
    </div>
  );
}

function UsersSettings() {
  const { users, reload, toast } = useApp();
  const save = async (u: User) => {
    if (!/^\d{4,6}$/.test(u.pin)) return toast({ kind: 'error', text: 'El PIN debe tener 4 a 6 números' });
    if (users.some((x) => x.id !== u.id && x.pin === u.pin)) return toast({ kind: 'error', text: 'Ese PIN ya lo usa otro usuario' });
    await saveUser(u);
    await reload();
    toast({ kind: 'ok', text: `${u.name} guardado` });
  };
  return (
    <div className="card">
      <h2>Usuarios</h2>
      {users.map((u) => (
        <UserRow key={u.id} u={u} onSave={save} />
      ))}
      <button className="btn" onClick={() => save({ id: crypto.randomUUID(), name: 'Cajero 2', role: 'cajero', pin: String(Math.floor(1000 + Math.random() * 9000)) })}>
        + Agregar cajero
      </button>
    </div>
  );
}

function UserRow({ u, onSave }: { u: User; onSave: (u: User) => void }) {
  const [x, setX] = useState(u);
  return (
    <div className="user-row">
      <input value={x.name} onChange={(e) => setX({ ...x, name: e.target.value })} />
      <select value={x.role} onChange={(e) => setX({ ...x, role: e.target.value as User['role'] })}>
        <option value="cajero">Cajero / Barra</option>
        <option value="admin">Admin / Organizador</option>
      </select>
      <input inputMode="numeric" value={x.pin} onChange={(e) => setX({ ...x, pin: e.target.value.replace(/\D/g, '').slice(0, 6) })} aria-label="PIN" />
      <button className="btn small primary" onClick={() => onSave(x)}>
        Guardar
      </button>
    </div>
  );
}

function DataSettings() {
  const { reload, toast, logout, shift } = useApp();
  const file = useRef<HTMLInputElement>(null);
  return (
    <div className="card">
      <h2>Datos y backup</h2>
      <p className="muted">Todo se guarda en este dispositivo. Bajá un backup al final de la noche (y cuando cambies de equipo).</p>
      <div className="actions">
        <button className="btn big" onClick={async () => download(`tutrago-backup-${stamp()}.json`, JSON.stringify(await exportAll()), 'application/json')} data-testid="backup">
          Descargar backup completo
        </button>
        <button className="btn big" onClick={() => file.current?.click()}>
          Restaurar backup…
        </button>
        <input
          ref={file}
          type="file"
          accept="application/json"
          hidden
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            try {
              const data = JSON.parse(await f.text());
              if (!confirm('Esto REEMPLAZA todos los datos de este equipo por los del backup. ¿Seguir?')) return;
              await importAll(data);
              await reload();
              toast({ kind: 'ok', text: 'Backup restaurado' });
            } catch (err: any) {
              toast({ kind: 'error', text: err.message });
            } finally {
              e.target.value = '';
            }
          }}
        />
        <button
          className="btn danger"
          onClick={async () => {
            if (shift) return toast({ kind: 'error', text: 'Cerrá la caja antes de borrar todo' });
            if (!confirm('¿Borrar TODAS las ventas, cajas y carta y volver a la configuración inicial?')) return;
            if (prompt('Escribí BORRAR para confirmar') !== 'BORRAR') return;
            await wipeAll();
            localStorage.clear();
            logout();
            location.reload();
          }}
        >
          Borrar todo (reset de fábrica)
        </button>
      </div>
    </div>
  );
}
