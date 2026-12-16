import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Modal } from '../components/ui';
import { api, type QrOrder } from '../lib/cloud';
import { uid } from '../lib/db';
import { money, time } from '../lib/format';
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
          <div key={o.id} className="qr-order" data-testid={`qr-order-${o.code}`}>
            <div className="qr-code">{o.code}</div>
            <div className="qr-items">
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
                Cargar y cobrar
              </button>
              <button className="btn small danger" onClick={() => confirm(`¿Cancelar pedido ${o.code}?`) && onCancel(o)}>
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
