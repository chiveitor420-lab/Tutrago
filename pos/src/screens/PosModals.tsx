import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Gift } from 'lucide-react';
import { Modal, PinPad } from '../components/ui';
import type { SaleItem } from '../lib/types';
import { api, type QrOrder } from '../lib/cloud';
import { uid } from '../lib/db';
import { money, time } from '../lib/format';
import { loadAllSales } from '../lib/store';
import { ORGANIZERS_NOTE, VOYANT_VOUCHERS } from '../lib/voyant';
import { useApp } from '../state';

/** Billetes argentinos para el "paga con". */
const BILLS = [1000, 2000, 10000, 20000];

export function suggestions(total: number): number[] {
  const out = new Set<number>();
  for (const b of [1000, 2000, 5000, 10000, 20000]) out.add(Math.ceil(total / b) * b);
  return [...out].filter((v) => v > total).sort((a, b) => a - b).slice(0, 4);
}

/** Calculadora de vuelto: Enter o "EXACTO" cobra sin vuelto. */
export function CashModal({ total, onConfirm, onClose }: { total: number; onConfirm: (given?: number) => void; onClose: () => void }) {
  const [given, setGiven] = useState(0);
  const change = given - total;
  const ok = given === 0 || given >= total;
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && ok) (e.preventDefault(), onConfirm(given > 0 ? given : undefined));
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });
  return (
    <Modal title={`Efectivo · ${money(total)}`} onClose={onClose}>
      <div className="cash">
        <button className="btn pay pay-efectivo huge" onClick={() => onConfirm(undefined)} data-testid="cash-exact">
          <span className="pay-label">EXACTO · cobrar</span>
          <span className="pay-hint">Enter</span>
        </button>
        <p className="muted">o tocá con cuánto paga (se suman):</p>
        <div className="cash-grid">
          {suggestions(total).map((v) => (
            <button key={'s' + v} className="btn big" onClick={() => setGiven(v)} data-testid={`cash-sug-${v}`}>
              {money(v)}
            </button>
          ))}
          {BILLS.map((v) => (
            <button key={'b' + v} className="btn big ghostish" onClick={() => setGiven((g) => g + v)} data-testid={`cash-add-${v}`}>
              + {money(v)}
            </button>
          ))}
        </div>
        <div className="cash-result">
          <div>
            <small className="muted">Paga con</small>
            <b data-testid="cash-given">{money(given)}</b>
          </div>
          <div className={change >= 0 && given ? 'ok' : ''}>
            <small className="muted">Vuelto</small>
            <b className="cash-change" data-testid="cash-change">
              {given ? (change >= 0 ? money(change) : `faltan ${money(-change)}`) : '—'}
            </b>
          </div>
        </div>
        <div className="actions">
          <button className="btn ghost" onClick={() => setGiven(0)}>
            Borrar
          </button>
          <button className="btn primary huge" disabled={!ok || !given} onClick={() => onConfirm(given)} data-testid="cash-confirm">
            Cobrar y dar {given >= total ? money(change) : ''} de vuelto
          </button>
        </div>
      </div>
    </Modal>
  );
}

type MpState = { phase: 'creating' } | { phase: 'waiting'; url: string; qr: string } | { phase: 'error'; error: string };

/** Cobro MP en curso: sobrevive a una recarga para no perder un pago que entra tarde. */
export const MP_PENDING_KEY = 'tt-mp-pending';
export interface MpPending {
  ref: string;
  url?: string;
  total: number;
  at: number;
}
export function loadMpPending(): MpPending | null {
  try {
    const p = JSON.parse(localStorage.getItem(MP_PENDING_KEY) ?? 'null') as MpPending | null;
    return p && Date.now() - p.at < 12 * 60_000 ? p : null; // la preferencia vence a los 10 min
  } catch {
    return null;
  }
}
const clearMpPending = () => localStorage.removeItem(MP_PENDING_KEY);

/**
 * Cobro con QR de Mercado Pago por el monto exacto. Espera la acreditación y recién
 * ahí registra la venta (una sola vez). Si la nube falla, se puede confirmar a mano.
 */
export function MpModal({ total, onPaid, onManual, onClose }: { total: number; onPaid: (paymentId: string) => void; onManual: () => void; onClose: () => void }) {
  const { settings, toast } = useApp();
  const [st, setSt] = useState<MpState>({ phase: 'creating' });
  const resumed = useRef(loadMpPending());
  const ref = useRef(resumed.current && resumed.current.total === total ? resumed.current.ref : uid());
  const done = useRef(false); // una vez resuelto (pagado, manual o cancelado) no se registra nada más
  const cbs = useRef({ onPaid, onManual, onClose });
  cbs.current = { onPaid, onManual, onClose };

  const finish = (kind: 'paid' | 'manual' | 'cancel', paymentId = '') => {
    if (done.current) return;
    done.current = true;
    clearMpPending();
    if (kind === 'paid') cbs.current.onPaid(paymentId);
    else if (kind === 'manual') cbs.current.onManual();
    else cbs.current.onClose();
  };

  useEffect(() => {
    let stop = false;
    let timer: any;
    (async () => {
      try {
        let url = resumed.current?.ref === ref.current ? resumed.current.url : undefined;
        if (!url) {
          const r = await api<{ url: string }>(settings, 'mp/create', { method: 'POST', json: { ref: ref.current, amount: total, title: `${settings.eventName} - consumo` } });
          url = r.url;
        }
        if (stop || done.current) return;
        localStorage.setItem(MP_PENDING_KEY, JSON.stringify({ ref: ref.current, url, total, at: resumed.current?.ref === ref.current ? resumed.current.at : Date.now() }));
        const qr = await QRCode.toDataURL(url, { margin: 1, width: 360, errorCorrectionLevel: 'M' });
        if (stop || done.current) return;
        setSt({ phase: 'waiting', url, qr });
        const poll = async () => {
          if (stop || done.current) return;
          try {
            const s = await api<{ status: string; paymentId?: string }>(settings, `mp/status?ref=${ref.current}`);
            if (stop || done.current) return; // el modal ya se cerró mientras esperábamos
            if (s.status === 'approved') return finish('paid', s.paymentId ?? '');
            if (s.status === 'rejected') setSt((x) => (x.phase === 'waiting' ? x : { phase: 'error', error: 'El pago fue rechazado. Pedile que pruebe de nuevo.' }));
          } catch {
            /* sigue intentando */
          }
          timer = setTimeout(poll, 2000);
        };
        timer = setTimeout(poll, 1500);
      } catch (e: any) {
        if (!stop) setSt({ phase: 'error', error: e.message });
      }
    })();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cancel = async () => {
    if (done.current) return;
    // última consulta: si el pago entró justo, se registra en vez de cancelar
    try {
      const s = await api<{ status: string; paymentId?: string }>(settings, `mp/status?ref=${ref.current}`, {}, 4000);
      if (s.status === 'approved') {
        toast({ kind: 'ok', text: '¡El pago ya había entrado! Venta registrada.' });
        return finish('paid', s.paymentId ?? '');
      }
    } catch {
      /* sin red: se cancela igual */
    }
    finish('cancel');
  };

  return (
    <Modal title={`Mercado Pago · ${money(total)}`} onClose={cancel}>
      <div className="mp" data-testid="mp-modal">
        {resumed.current?.ref === ref.current && <div className="banner">Se retomó un cobro de MP que había quedado abierto.</div>}
        {st.phase === 'creating' && <p className="muted">Generando QR…</p>}
        {st.phase === 'waiting' && (
          <>
            <img className="mp-qr" src={st.qr} alt="QR de pago" data-testid="mp-qr" data-url={st.url} data-ref={ref.current} />
            <p className="mp-wait">
              <span className="spinner" /> Esperando el pago… se registra solo al acreditarse.
            </p>
          </>
        )}
        {st.phase === 'error' && <div className="banner warn">{st.error}</div>}
        <div className="actions">
          <button className="btn danger" onClick={cancel} data-testid="mp-cancel">
            Cancelar
          </button>
          <button
            className="btn"
            onClick={() => confirm('¿Viste el pago acreditado en la app de Mercado Pago?') && finish('manual')}
            data-testid="mp-manual"
          >
            Ya vi el pago (confirmar a mano)
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function useQrOrders(enabled: boolean) {
  const { settings } = useApp();
  const [orders, setOrders] = useState<QrOrder[]>([]);
  const [error, setError] = useState<string>();
  const refresh = async () => {
    try {
      await flushTakes(settings);
      const r = await api<{ orders: QrOrder[] }>(settings, 'orders');
      setOrders(r.orders);
      setError(undefined);
    } catch (e: any) {
      setError(e.message);
    }
  };
  useEffect(() => {
    if (!enabled) return setOrders([]);
    refresh();
    const t = setInterval(refresh, 8000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, settings.apiBase, settings.apiKey]);
  return { orders, error, refresh };
}

export function QrOrdersModal({
  orders,
  error,
  onLoad,
  onCancel,
  onClose,
}: {
  orders: QrOrder[];
  error?: string;
  onLoad: (o: QrOrder) => void;
  onCancel: (o: QrOrder) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState('');
  const list = orders.filter((o) => !q || o.code.includes(q.toUpperCase()));
  return (
    <Modal title="Pedidos desde el celular" onClose={onClose} wide>
      {error && <div className="banner warn">{error}</div>}
      <label className="field">
        <span>Buscar código</span>
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ej: K27" data-testid="qr-search" />
      </label>
      {!list.length && <p className="muted">No hay pedidos pendientes.</p>}
      <div className="qr-orders">
        {list.map((o) => (
          <div key={o.id} className={`qr-order ${o.courtesy ? 'courtesy' : ''}`} data-testid={`qr-order-${o.code}`}>
            <div className="qr-code">{o.code}</div>
            <div className="qr-items">
              {o.courtesy && (
                <span className="tag courtesy-tag" data-testid={`qr-courtesy-${o.code}`}>
                  <Gift className="ic" size={13} /> CORTESÍA · {o.courtesy.name}
                </span>
              )}
              {o.items.map((i, k) => (
                <div key={k}>
                  {i.qty}x {i.name}
                  {i.variantLabel && <small className="muted"> · {i.variantLabel}</small>}
                </div>
              ))}
              <small className="muted">{time(o.createdAt)}</small>
            </div>
            <div className="qr-right">
              <b>{money(o.total)}</b>
              <button className="btn primary" onClick={() => onLoad(o)} data-testid={`qr-load-${o.code}`}>
                {o.courtesy ? 'Cargar y entregar' : 'Cargar y cobrar'}
              </button>
              <button
                className="btn small danger"
                onClick={() => confirm(o.courtesy ? `¿Cancelar la cortesía ${o.code}? Se le devuelve el crédito a ${o.courtesy.name}.` : `¿Cancelar pedido ${o.code}?`) && onCancel(o)}
              >
                Cancelar
              </button>
            </div>
          </div>
        ))}
      </div>
    </Modal>
  );
}

/** "Pedido cobrado" pendiente de avisar al servidor (se reintenta hasta que entre). */
const TAKES_KEY = 'tt-pending-takes';
export function queueTake(id: string, ticket: string) {
  const list: { id: string; ticket: string }[] = JSON.parse(localStorage.getItem(TAKES_KEY) ?? '[]');
  list.push({ id, ticket });
  localStorage.setItem(TAKES_KEY, JSON.stringify(list));
}
export async function flushTakes(s: Parameters<typeof api>[0]) {
  const list: { id: string; ticket: string }[] = JSON.parse(localStorage.getItem(TAKES_KEY) ?? '[]');
  const left: typeof list = [];
  for (const t of list) {
    try {
      await api(s, 'orders/take', { method: 'POST', json: t });
    } catch (e: any) {
      if (e.status !== 409) left.push(t); // 409 = cancelado: no reintentar
    }
  }
  localStorage.setItem(TAKES_KEY, JSON.stringify(left));
}

/**
 * Cortesía cargada en el mostrador (plan B, la persona vino sin celular):
 *  - con su código: se valida y descuenta en la nube (necesita conexión).
 *  - sin código: un admin la autoriza con su PIN (anda sin Internet; suma al contador al sincronizar).
 */
export function CourtesyModal({
  items,
  cloudOn,
  onCode,
  onAdmin,
  onClose,
}: {
  items: SaleItem[];
  cloudOn: boolean;
  onCode: (code: string) => Promise<void>;
  onAdmin: (name: string, adminName: string) => void;
  onClose: () => void;
}) {
  const { users, settings } = useApp();
  const [mode, setMode] = useState<'code' | 'admin'>(cloudOn ? 'code' : 'admin');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const [pinErr, setPinErr] = useState<string>();
  const [cloudRoster, setCloudRoster] = useState<{ code: string; name: string; quota: number; used: number; active: boolean; allowedProductIds: string[]; note?: string }[]>([]);
  const [localRoster, setLocalRoster] = useState<{ code: string; name: string; quota: number; used: number; active: boolean; allowedProductIds: string[]; note?: string }[]>([]);
  const units = items.reduce((a, i) => a + i.qty, 0);
  const list = items.reduce((a, i) => a + (i.unitPrice + (i.discount ?? 0)) * i.qty, 0);

  useEffect(() => {
    if (!cloudOn) return;
    api<{ vouchers: typeof cloudRoster }>(settings, 'vouchers')
      .then((r) => setCloudRoster(r.vouchers ?? []))
      .catch(() => {});
  }, [cloudOn, settings]);

  useEffect(() => {
    loadAllSales()
      .then((sales) => {
        const byCode = new Map<string, number>();
        const byName = new Map<string, number>();
        for (const s of sales) {
          if (s.voided || s.method !== 'cortesia') continue;
          const u = s.items.reduce((a, i) => a + i.qty, 0);
          const c = s.courtesy?.code?.toUpperCase();
          const n = s.courtesy?.name?.trim().toLowerCase();
          if (c) byCode.set(c, (byCode.get(c) ?? 0) + u);
          else if (n) byName.set(n, (byName.get(n) ?? 0) + u);
        }
        setLocalRoster(
          VOYANT_VOUCHERS.map((d) => ({
            code: d.code,
            name: d.name,
            quota: d.quota,
            used: (byCode.get(d.code.toUpperCase()) ?? 0) + (byName.get(d.name.trim().toLowerCase()) ?? 0),
            active: d.active,
            allowedProductIds: d.allowedProductIds,
            note: d.note,
          }))
        );
      })
      .catch(() => {});
  }, []);

  const pickList = (cloudOn && cloudRoster.length ? cloudRoster : localRoster).filter((v) => {
    const q = search.trim().toLowerCase();
    if (!q) return v.active;
    return `${v.name} ${v.code}`.toLowerCase().includes(q);
  });

  const submitCode = async () => {
    if (!code.trim() || busy) return;
    setBusy(true);
    setErr(undefined);
    try {
      await onCode(code.trim());
    } catch (e: any) {
      setErr(e.status ? e.message : `${e.message}. Sin conexión: usá "Autorizar con PIN admin".`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`Cortesía ($0) · ${units} ${units === 1 ? 'unidad' : 'unidades'}`} onClose={onClose}>
      <div className="courtesy-modal" data-testid="courtesy-modal">
        <p className="small">
          {items.map((i) => `${i.qty}x ${i.name}${i.variantLabel ? ` (${i.variantLabel})` : ''}`).join(', ')}{' '}
          <span className="muted">· valor carta {money(list)}</span>
        </p>
        <p className="muted small">No suma a Efectivo, MP ni Posnet. Descuenta stock e imprime la comanda.</p>
        <div className="seg">
          <button className={`btn ${mode === 'code' ? 'active' : ''}`} disabled={!cloudOn} onClick={() => setMode('code')} data-testid="courtesy-mode-code">
            Con código
          </button>
          <button className={`btn ${mode === 'admin' ? 'active' : ''}`} onClick={() => setMode('admin')} data-testid="courtesy-mode-admin">
            Autorizar con PIN admin
          </button>
        </div>
        {!cloudOn && <div className="banner">Los códigos necesitan la nube activada. Sin nube, sólo con PIN de admin.</div>}
        {mode === 'code' ? (
          <>
            <label className="field">
              <span>Código de la persona</span>
              <input
                autoFocus
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                onKeyDown={(e) => e.key === 'Enter' && submitCode()}
                placeholder="Ej: MARTIN, TUGU, BAR1"
                autoCapitalize="characters"
                data-testid="courtesy-code"
              />
            </label>
            <label className="field">
              <span>Elegir rápido de la nómina (cupo restante)</span>
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar nombre o código…" />
            </label>
            <div className="courtesy-pick-list" data-testid="courtesy-pick-list">
              {pickList.map((v) => {
                const left = Math.max(0, v.quota - v.used);
                const onlyCoca = v.allowedProductIds.length === 1 && v.allowedProductIds[0] === 'coca';
                return (
                  <button
                    key={v.code}
                    type="button"
                    className={`courtesy-pick-row ${code === v.code ? 'on' : ''} ${left === 0 || !v.active ? 'muted' : ''}`}
                    onClick={() => setCode(v.code)}
                  >
                    <span>
                      <b>{v.name}</b> <small className="muted">{v.code}</small>
                      {onlyCoca && <small className="tag">Solo Coca-Cola</small>}
                      {!v.active && <small className="tag reserve-tag">RESERVA</small>}
                    </span>
                    <span className="num">
                      {v.used}/{v.quota} <small className="muted">(quedan {left})</small>
                    </span>
                  </button>
                );
              })}
              {!pickList.length && <p className="muted small">Sin coincidencias.</p>}
            </div>
            {err && <div className="banner warn" data-testid="courtesy-error">{err}</div>}
            <button className="btn pay pay-cortesia huge" disabled={!code.trim() || busy} onClick={submitCode} data-testid="courtesy-code-ok">
              {busy ? 'Validando…' : 'Validar y entregar ($0)'}
            </button>
          </>
        ) : (
          <>
            <label className="field">
              <span>Para quién</span>
              <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Ej: Sonidista, DJ invitado" data-testid="courtesy-name" />
            </label>
            <div className="courtesy-pick-list" data-testid="courtesy-pick-list-offline">
              {pickList.map((v) => {
                const left = Math.max(0, v.quota - v.used);
                const onlyCoca = v.allowedProductIds.length === 1 && v.allowedProductIds[0] === 'coca';
                return (
                  <button
                    key={v.code}
                    type="button"
                    className={`courtesy-pick-row ${name === v.name ? 'on' : ''} ${left === 0 || !v.active ? 'muted' : ''}`}
                    onClick={() => setName(v.name)}
                  >
                    <span>
                      <b>{v.name}</b> <small className="muted">{v.code}</small>
                      {onlyCoca && <small className="tag">Solo Coca-Cola</small>}
                      {!v.active && <small className="tag reserve-tag">RESERVA</small>}
                    </span>
                    <span className="num">
                      {v.used}/{v.quota} <small className="muted">(quedan {left})</small>
                    </span>
                  </button>
                );
              })}
            </div>
            {name.trim() ? (
              <>
                <p>PIN de un administrador para autorizar:</p>
                <p className="muted small">{ORGANIZERS_NOTE}</p>
                <PinPad
                  error={pinErr}
                  onSubmit={(pin) => {
                    const admin = users.find((u) => u.role === 'admin' && u.pin === pin);
                    if (admin) onAdmin(name.trim(), admin.name);
                    else setPinErr('PIN incorrecto ' + Date.now().toString().slice(-2));
                  }}
                />
              </>
            ) : (
              <p className="muted">Escribí el nombre y después el PIN.</p>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
