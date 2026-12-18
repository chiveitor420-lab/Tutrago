import { Printer } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { api, mpOAuthDisconnect, mpOAuthStart, mpOAuthStatus, pullCatalog, pushCatalog, type MpOAuthStatus } from '../lib/cloud';
import { markAllDirty, setCatalogVersion } from '../lib/store';
import { dateTime } from '../lib/format';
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
          <CajaSettings />
          <CloudSettings />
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
              <Printer className="ic" size={17} />
              Imprimir ticket de prueba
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

function CajaSettings() {
  const { settings, updateSettings } = useApp();
  const num = (k: keyof typeof settings, v: string, min: number, max: number) => {
    const n = parseInt(v, 10);
    if (Number.isFinite(n)) updateSettings({ [k]: Math.min(max, Math.max(min, n)) } as any);
  };
  return (
    <div className="card">
      <h2>Caja</h2>
      <label className="check">
        <input type="checkbox" checked={settings.cashChange} onChange={(e) => updateSettings({ cashChange: e.target.checked })} data-testid="cashchange-toggle" />
        Calculadora de vuelto al cobrar en efectivo (Enter = exacto)
      </label>
      <div className="form-grid">
        <label className="field">
          <span>Copias de cada comanda</span>
          <select value={settings.copies} onChange={(e) => updateSettings({ copies: Number(e.target.value) })} data-testid="copies">
            <option value={1}>1 (solo comanda)</option>
            <option value={2}>2 (cliente + barra)</option>
            <option value={3}>3 (cliente + barra + control)</option>
          </select>
        </label>
      </div>
      <label className="check">
        <input type="checkbox" checked={settings.autoBackup} onChange={(e) => updateSettings({ autoBackup: e.target.checked })} />
        Backup automático (descarga un JSON en la carpeta Descargas)
      </label>
      <div className="form-grid">
        <label className="field">
          <span>Cada cuántos minutos</span>
          <input type="number" value={settings.autoBackupMinutes} onChange={(e) => num('autoBackupMinutes', e.target.value, 5, 600)} />
        </label>
        <label className="field">
          <span>o cada cuántas ventas</span>
          <input type="number" value={settings.autoBackupSales} onChange={(e) => num('autoBackupSales', e.target.value, 5, 1000)} />
        </label>
      </div>
      <p className="muted small">La primera vez Chrome puede preguntar "¿Permitir descargas múltiples?": respondé Permitir.</p>
    </div>
  );
}

function CloudSettings() {
  const { settings, updateSettings, cloud, syncCloud, reload, toast } = useApp();
  const [testing, setTesting] = useState(false);
  const [poster, setPoster] = useState<string>();
  const [mpState, setMpState] = useState<MpOAuthStatus | null>(null);
  const [mpBusy, setMpBusy] = useState(false);
  const [form, setForm] = useState({ apiBase: settings.apiBase, apiKey: settings.apiKey, deviceCode: settings.deviceCode, deviceName: settings.deviceName });
  const origin = (settings.apiBase || (typeof location !== 'undefined' ? location.origin : '')).replace(/\/$/, '');
  const orderUrl = `${origin}/pedir`;
  const panelUrl = `${origin}/panel`;

  useEffect(() => {
    QRCode.toDataURL(orderUrl, { margin: 1, width: 480 }).then(setPoster);
  }, [orderUrl]);

  const refreshMpStatus = async () => {
    if (!settings.cloudEnabled || !settings.apiKey) {
      setMpState(null);
      return;
    }
    try {
      setMpState(await mpOAuthStatus(settings));
    } catch {
      setMpState(null);
    }
  };

  useEffect(() => {
    refreshMpStatus();
  }, [settings.cloudEnabled, settings.apiKey, settings.apiBase]);

  const save = async () => {
    const code = form.deviceCode.trim().toUpperCase().slice(0, 2);
    await updateSettings({ apiBase: form.apiBase.trim(), apiKey: form.apiKey.trim(), deviceCode: code, deviceName: form.deviceName.trim() || 'Caja' });
    toast({ kind: 'ok', text: 'Guardado' });
  };

  const test = async () => {
    setTesting(true);
    try {
      const s = { ...settings, apiBase: form.apiBase.trim(), apiKey: form.apiKey.trim() };
      const h = await api(s, 'health');
      await api(s, 'catalog'); // valida la clave
      toast({ kind: 'ok', text: `Nube OK · base de datos ${h.db ? 'OK' : 'FALTA'} · Mercado Pago ${h.mp ? 'OK' : 'sin configurar'}` });
    } catch (e: any) {
      toast({ kind: 'error', text: e.message });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="card">
      <h2>Nube, multi-caja y pagos (opcional)</h2>
      <p className="muted">
        La caja vende igual sin Internet. Con la nube activada: respaldo de ventas en el servidor, varias cajas a la vez, panel en vivo, carta compartida,
        cobro con QR de Mercado Pago y pedidos desde el celular.
      </p>
      <div className="form-grid">
        <label className="field">
          <span>Servidor (vacío = este mismo sitio)</span>
          <input value={form.apiBase} onChange={(e) => setForm({ ...form, apiBase: e.target.value })} placeholder="https://tutrago-pos.vercel.app" data-testid="cloud-base" />
        </label>
        <label className="field">
          <span>Clave de caja</span>
          <input type="password" value={form.apiKey} onChange={(e) => setForm({ ...form, apiKey: e.target.value })} data-testid="cloud-key" />
        </label>
        <label className="field">
          <span>Letra de esta caja (si hay varias)</span>
          <input value={form.deviceCode} onChange={(e) => setForm({ ...form, deviceCode: e.target.value })} placeholder="A" maxLength={2} data-testid="cloud-code" />
        </label>
        <label className="field">
          <span>Nombre de esta caja</span>
          <input value={form.deviceName} onChange={(e) => setForm({ ...form, deviceName: e.target.value })} />
        </label>
      </div>
      <div className="actions">
        <button className="btn primary big" onClick={save} data-testid="cloud-save">
          Guardar
        </button>
        <button className="btn big" onClick={test} disabled={testing} data-testid="cloud-test">
          Probar conexión
        </button>
      </div>
      <label className="check">
        <input
          type="checkbox"
          checked={settings.cloudEnabled}
          disabled={!settings.apiKey}
          onChange={(e) => updateSettings({ cloudEnabled: e.target.checked })}
          data-testid="cloud-toggle"
        />
        Sincronizar con la nube
      </label>
      {settings.cloudEnabled && (
        <>
          <div className="printer-status">
            <span className={`dot ${cloud.state === 'ok' ? 'ok' : cloud.state === 'syncing' ? 'ok' : 'bad'}`} />
            <b data-testid="cloud-status">
              {cloud.state === 'ok' ? 'Sincronizado' : cloud.state === 'syncing' ? 'Sincronizando…' : cloud.state === 'error' ? 'Sin conexión' : 'Apagado'}
            </b>
            <span className="muted">
              {cloud.pending ? ` · ${cloud.pending} pendientes de subir` : ''}
              {cloud.lastSync ? ` · último ${dateTime(cloud.lastSync)}` : ''}
              {cloud.error ? ` · ${cloud.error}` : ''}
            </span>
          </div>
          <div className="actions">
            <button className="btn" onClick={syncCloud} data-testid="cloud-sync">
              Sincronizar ahora
            </button>
            <button
              className="btn"
              onClick={async () => {
                try {
                  await pushCatalog(settings);
                  toast({ kind: 'ok', text: 'Carta publicada: las otras cajas y el menú QR la reciben en segundos' });
                } catch (e: any) {
                  toast({ kind: 'error', text: e.message });
                }
              }}
              data-testid="cloud-push-catalog"
            >
              Publicar carta de esta caja
            </button>
            <button
              className="btn"
              onClick={async () => {
                try {
                  await setCatalogVersion(0);
                  const r = await pullCatalog(settings);
                  await reload();
                  toast({ kind: r.updated ? 'ok' : 'info', text: r.updated ? 'Carta bajada de la nube' : 'La nube todavía no tiene carta publicada' });
                } catch (e: any) {
                  toast({ kind: 'error', text: e.message });
                }
              }}
            >
              Bajar carta de la nube
            </button>
            <button
              className="btn danger"
              onClick={async () => {
                if (prompt('Esto borra de la NUBE todas las ventas, cajas y pedidos (la carta queda). Útil después del ensayo. Escribí BORRAR') !== 'BORRAR') return;
                try {
                  await api(settings, 'admin/reset', { method: 'POST', json: { confirm: 'BORRAR' } });
                  toast({ kind: 'ok', text: 'Datos de la nube borrados' });
                } catch (e: any) {
                  toast({ kind: 'error', text: e.message });
                }
              }}
            >
              Borrar datos de la nube
            </button>
            <button
              className="btn"
              onClick={async () => {
                await markAllDirty();
                await syncCloud();
                toast({ kind: 'ok', text: 'Se re-subió todo el historial' });
              }}
            >
              Re-subir todo
            </button>
          </div>
          <label className="check">
            <input type="checkbox" checked={settings.mpEnabled} onChange={(e) => updateSettings({ mpEnabled: e.target.checked })} data-testid="mp-toggle" />
            Cobrar "MP QR" con QR de Mercado Pago por el monto exacto (se confirma solo al acreditarse)
          </label>
          <div className="banner" data-testid="mp-oauth-box">
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
              <div>
                <strong>Cuenta de Mercado Pago del evento</strong>
                <div className="small muted">
                  {mpState?.source === 'oauth' && mpState.connected
                    ? `Conectada: ${mpState.account?.nickname || mpState.account?.email || mpState.account?.userId || 'Cuenta vinculada'}`
                    : mpState?.source === 'env'
                      ? 'Conectada por variable fija del servidor (MP_ACCESS_TOKEN)'
                      : mpState?.source === 'mock'
                        ? 'Modo simulado activo (MP_MOCK=1)'
                        : mpState?.configured
                          ? 'Sin cuenta vinculada. El organizador conecta su propio Mercado Pago en 1 clic.'
                          : 'Para habilitar la conexión en 1 clic, cargá MP_CLIENT_ID y MP_CLIENT_SECRET en el servidor.'}
                </div>
              </div>
              <div className="actions" style={{ margin: 0 }}>
                {mpState?.source === 'oauth' && mpState.connected ? (
                  <button
                    className="btn danger small"
                    disabled={mpBusy}
                    data-testid="mp-oauth-disconnect"
                    onClick={async () => {
                      if (!confirm('¿Desvincular la cuenta de Mercado Pago de este evento?')) return;
                      setMpBusy(true);
                      try {
                        await mpOAuthDisconnect(settings);
                        await refreshMpStatus();
                        toast({ kind: 'ok', text: 'Cuenta de Mercado Pago desvinculada' });
                      } catch (e: any) {
                        toast({ kind: 'error', text: e.message });
                      } finally {
                        setMpBusy(false);
                      }
                    }}
                  >
                    Desconectar
                  </button>
                ) : (
                  mpState?.configured && (
                    <button
                      className="btn primary small"
                      disabled={mpBusy}
                      data-testid="mp-oauth-connect"
                      onClick={async () => {
                        setMpBusy(true);
                        try {
                          const { url } = await mpOAuthStart(settings, '/');
                          window.location.href = url;
                        } catch (e: any) {
                          toast({ kind: 'error', text: e.message });
                          setMpBusy(false);
                        }
                      }}
                    >
                      Conectar cuenta de Mercado Pago
                    </button>
                  )
                )}
              </div>
            </div>
          </div>
          <label className="check">
            <input type="checkbox" checked={settings.qrOrdersEnabled} onChange={(e) => updateSettings({ qrOrdersEnabled: e.target.checked })} data-testid="qrorders-toggle" />
            Recibir pedidos desde el celular (QR en las mesas / barra)
          </label>
          <div className="two-col">
            <div className="poster">
              <h3>QR para que el público pida</h3>
              {poster && <img src={poster} alt="QR menú" className="poster-qr" />}
              <p className="small">
                <code>{orderUrl}</code>
              </p>
              <button
                className="btn"
                onClick={() => {
                  const w = window.open('', '_blank');
                  if (!w || !poster) return;
                  w.document.write(`<html><body style="font-family:sans-serif;text-align:center;padding:40px"><h1 style="font-size:48px;margin:0">${settings.eventName}</h1><h2 style="font-size:36px">Pedí tu trago desde el celu</h2><img src="${poster}" style="width:70%"/><p style="font-size:28px">Escaneá, armá tu pedido y pagá/retirá en barra con tu código</p></body></html>`);
                  w.document.close();
                  setTimeout(() => w.print(), 300);
                }}
              >
                Imprimir cartel A4
              </button>
            </div>
            <div className="poster">
              <h3>Panel en vivo (para el organizador)</h3>
              <p>Abrilo desde cualquier celular. Pide la clave de caja.</p>
              <p className="small">
                <a href={panelUrl} target="_blank" rel="noreferrer">
                  {panelUrl}
                </a>
              </p>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
