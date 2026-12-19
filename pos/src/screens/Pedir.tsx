import { CheckCircle2, Gift, Minus, Plus } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { money } from '../lib/format';
import { CATEGORIES } from '../lib/types';
import { inHours, VASO_BANNER } from '../lib/voyant';

interface MenuItem {
  id: string;
  name: string;
  detail?: string;
  category: string;
  price: number;
  priceVaso?: number;
  hours?: string;
  sort: number;
  variants: string[];
}
interface Line {
  productId: string;
  qty: number;
  variantLabel?: string;
}
interface Order {
  id: string;
  code: string;
  total: number;
  status: 'pending' | 'taken' | 'cancelled' | 'expired';
  items: { name: string; qty: number; variantLabel?: string }[];
  courtesy?: { name: string; quota: number; remaining: number };
}
/** Código de consumición / cortesía (DJs, staff, organización). */
interface Voucher {
  code: string;
  name: string;
  quota: number;
  used: number;
  remaining: number;
  active: boolean;
  enabled: boolean;
  globalRemaining: number | null;
  productIds: string[];
}

const ORDER_KEY = 'tt-my-order';
const VOUCHER_KEY = 'tt-my-voucher';

const plural = (n: number) => (n === 1 ? '1 consumición' : `${n} consumiciones`);

/** Reloj que se mueve: una captura de pantalla no sirve para retirar dos veces. */
function LiveClock() {
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="live-clock" aria-label="Hora actual">
      <span className="live-dot" /> {now.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
    </div>
  );
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`/api/${path}`, { ...init, headers: { 'Content-Type': 'application/json' } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `Error ${r.status}`);
  return j;
}

/** Página pública (/pedir): el cliente arma el pedido y recibe un código para pagar/retirar en barra. */
export function Pedir() {
  const [menu, setMenu] = useState<{ event?: { eventName?: string; eventSubtitle?: string }; products: MenuItem[] } | null>(null);
  const [err, setErr] = useState<string>();
  const [lines, setLines] = useState<Line[]>([]);
  const [pick, setPick] = useState<MenuItem | null>(null);
  const [order, setOrder] = useState<Order | null>(null);
  const [sending, setSending] = useState(false);
  const [voucher, setVoucher] = useState<Voucher | null>(null);
  const [codeOpen, setCodeOpen] = useState(false);
  const [codeInput, setCodeInput] = useState('');
  const [checking, setChecking] = useState(false);

  const lookup = async (code: string, quiet = false) => {
    setChecking(true);
    try {
      const v = await call<Voucher>(`public/voucher?c=${encodeURIComponent(code)}`);
      setVoucher(v);
      localStorage.setItem(VOUCHER_KEY, v.code);
      setCodeOpen(false);
      setErr(undefined);
      setLines([]);
    } catch (e: any) {
      if (!quiet) setErr(e.message);
      if (/inexistente/.test(e.message)) localStorage.removeItem(VOUCHER_KEY);
    } finally {
      setChecking(false);
    }
  };
  const leaveVoucher = () => {
    localStorage.removeItem(VOUCHER_KEY);
    setVoucher(null);
    setLines([]);
    const u = new URL(location.href);
    if (u.searchParams.has('c')) {
      u.searchParams.delete('c');
      history.replaceState(null, '', u.toString());
    }
  };

  const loadMenu = () =>
    call<any>('public/menu')
      .then((m) => (setMenu(m), setErr(undefined)))
      .catch((e) => setErr(e.message));

  useEffect(() => {
    loadMenu();
    // ?c=CODIGO (link de WhatsApp) o el último código usado en este celular
    const c = new URLSearchParams(location.search).get('c') || localStorage.getItem(VOUCHER_KEY);
    if (c) lookup(c);
    const saved = localStorage.getItem(ORDER_KEY);
    const fromLink = new URLSearchParams(location.search).has('c');
    if (saved)
      call<Order>(`public/order?id=${saved}`)
        .then((o) => {
          // entrando con un link de código, un pedido ya terminado no tapa el saldo (uno pendiente sí se muestra)
          if (fromLink && o.status !== 'pending') localStorage.removeItem(ORDER_KEY);
          else setOrder(o);
        })
        .catch(() => localStorage.removeItem(ORDER_KEY));
  }, []);

  // seguir el estado del pedido
  useEffect(() => {
    if (!order || order.status !== 'pending') return;
    const t = setInterval(() => call<Order>(`public/order?id=${order.id}`).then(setOrder).catch(() => {}), 5000);
    return () => clearInterval(t);
  }, [order]);

  const total = useMemo(
    () => (voucher ? 0 : lines.reduce((a, l) => a + (menu?.products.find((p) => p.id === l.productId)?.price ?? 0) * l.qty, 0)),
    [lines, menu, voucher]
  );
  const count = lines.reduce((a, l) => a + l.qty, 0);
  /** Cuántas consumiciones puede pedir ahora (su saldo y lo que queda del tope del evento). */
  const limit = voucher ? Math.min(voucher.remaining, voucher.globalRemaining ?? Infinity) : Infinity;
  const blocked = !voucher
    ? null
    : !voucher.enabled
      ? 'Las consumiciones están pausadas en este momento. Consultá con la organización.'
      : !voucher.active
        ? 'Tu código está pausado. Consultá con la organización.'
        : voucher.remaining <= 0
          ? 'Consumiciones agotadas: ya usaste todas las tuyas.'
          : voucher.globalRemaining === 0
            ? 'Consumiciones agotadas: se alcanzó el límite de consumiciones del evento.'
            : null;

  const add = (p: MenuItem, variantLabel?: string, d = 1) => {
    if (d > 0 && count + d > limit) {
      setErr(`Te ${limit === 1 ? 'queda 1 consumición' : `quedan ${limit} consumiciones`}.`);
      return;
    }
    setLines((ls) => {
      const ex = ls.find((l) => l.productId === p.id && l.variantLabel === variantLabel);
      if (!ex) return d > 0 ? [...ls, { productId: p.id, qty: d, variantLabel }] : ls;
      return ls.map((l) => (l === ex ? { ...l, qty: Math.min(20, l.qty + d) } : l)).filter((l) => l.qty > 0);
    });
  };

  const send = async () => {
    setSending(true);
    try {
      const o = await call<Order>('public/order', { method: 'POST', body: JSON.stringify(voucher ? { items: lines, code: voucher.code } : { items: lines }) });
      localStorage.setItem(ORDER_KEY, o.id);
      setOrder(o);
      setLines([]);
      setErr(undefined);
    } catch (e: any) {
      setErr(e.message);
      loadMenu();
      if (voucher) lookup(voucher.code, true);
    } finally {
      setSending(false);
    }
  };

  if (order?.courtesy)
    return (
      <div className="pedir courtesy">
        <div className="pedir-code-screen" data-testid="pedir-done">
          <p className="muted">{menu?.event?.eventName}</p>
          <p className="courtesy-hello">
            <Gift size={18} /> {order.courtesy.name}
          </p>
          {order.status === 'pending' && (
            <>
              <div className="courtesy-badge" data-testid="pedir-courtesy-ok">
                CORTESÍA VALIDADA · $0
              </div>
              <h2>Mostrá este código en la barra</h2>
              <div className="pedir-code" data-testid="pedir-code">
                {order.code}
              </div>
              <LiveClock />
            </>
          )}
          {order.status === 'taken' && (
            <>
              <div className="pedir-code ok"><CheckCircle2 size={112} strokeWidth={1.5} /></div>
              <div className="courtesy-delivered" data-testid="pedir-delivered">
                ENTREGADO
              </div>
              <p className="muted">Pedido {order.code} ya retirado. ¡Salud!</p>
            </>
          )}
          {(order.status === 'cancelled' || order.status === 'expired') && (
            <h2 data-testid="pedir-cancelled">El pedido {order.code} se canceló. Te devolvimos la consumición.</h2>
          )}
          <ul className="pedir-summary">
            {order.items.map((i, k) => (
              <li key={k}>
                {i.qty}x {i.name}
                {i.variantLabel ? ` (${i.variantLabel})` : ''}
              </li>
            ))}
          </ul>
          <p className="courtesy-left" data-testid="pedir-left">
            Te {order.courtesy.remaining === 1 ? 'queda' : 'quedan'} {plural(order.courtesy.remaining)}
          </p>
          <button
            className="btn big"
            onClick={() => {
              localStorage.removeItem(ORDER_KEY);
              setOrder(null);
              if (voucher) lookup(voucher.code, true);
            }}
            data-testid="pedir-new"
          >
            Volver
          </button>
        </div>
      </div>
    );

  if (order)
    return (
      <div className="pedir">
        <div className="pedir-code-screen" data-testid="pedir-done">
          <p className="muted">{menu?.event?.eventName}</p>
          {order.status === 'pending' && (
            <>
              <h2>Mostrá este código en la barra</h2>
              <div className="pedir-code" data-testid="pedir-code">
                {order.code}
              </div>
              <div className="pedir-total">{money(order.total)}</div>
              <p>Pagás en la barra (efectivo, QR o tarjeta) y te dan tu trago.</p>
            </>
          )}
          {order.status === 'taken' && (
            <>
              <div className="pedir-code ok"><CheckCircle2 size={112} strokeWidth={1.5} /></div>
              <h2 data-testid="pedir-taken">¡Pedido {order.code} cobrado! Retiralo en la barra.</h2>
            </>
          )}
          {(order.status === 'cancelled' || order.status === 'expired') && <h2>El pedido {order.code} se canceló. Podés hacer otro.</h2>}
          <ul className="pedir-summary">
            {order.items.map((i, k) => (
              <li key={k}>
                {i.qty}x {i.name}
                {i.variantLabel ? ` (${i.variantLabel})` : ''}
              </li>
            ))}
          </ul>
          <button className="btn big" onClick={() => (localStorage.removeItem(ORDER_KEY), setOrder(null))} data-testid="pedir-new">
            Hacer otro pedido
          </button>
        </div>
      </div>
    );

  return (
    <div className="pedir">
      <header className="pedir-head">
        <span className="logo">TuTrago</span>
        <h1>{menu?.event?.eventName ?? 'Carta'}</h1>
        {voucher ? (
          <div className="courtesy-head" data-testid="voucher-head">
            <b>
              <Gift size={18} /> Hola {voucher.name}
            </b>
            <span data-testid="voucher-left">
              Te {voucher.remaining === 1 ? 'queda' : 'quedan'} {voucher.remaining} de {voucher.quota} consumiciones
            </span>
            <button className="btn ghost small" onClick={leaveVoucher} data-testid="voucher-leave">
              Salir
            </button>
          </div>
        ) : (
          <>
            <p className="muted">Armá tu pedido, te damos un código y pagás/retirás en la barra.</p>
            {!codeOpen ? (
              <button className="btn ghost small courtesy-open" onClick={() => setCodeOpen(true)} data-testid="voucher-open">
                <Gift size={16} /> Tengo código de consumición
              </button>
            ) : (
              <div className="courtesy-entry">
                <input
                  autoFocus
                  value={codeInput}
                  onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
                  onKeyDown={(e) => e.key === 'Enter' && codeInput.trim() && lookup(codeInput.trim())}
                  placeholder="Tu código"
                  autoCapitalize="characters"
                  data-testid="voucher-input"
                />
                <button className="btn primary" disabled={!codeInput.trim() || checking} onClick={() => lookup(codeInput.trim())} data-testid="voucher-check">
                  {checking ? '…' : 'Validar'}
                </button>
              </div>
            )}
          </>
        )}
      </header>
      {err && <div className="banner warn" data-testid="pedir-error">{err}</div>}
      {!voucher && menu && menu.products.length > 0 && (
        <div className="banner vaso-banner" data-testid="pedir-vaso-banner">
          {VASO_BANNER}
        </div>
      )}
      {blocked && (
        <div className="banner warn courtesy-blocked" data-testid="voucher-blocked">
          {blocked}
        </div>
      )}
      {!menu && !err && <p className="muted center">Cargando carta…</p>}
      {menu && !menu.products.length && <p className="muted center">La carta todavía no está disponible.</p>}
      {!blocked && CATEGORIES.map((c) => {
        const ps = (menu?.products ?? [])
          .filter((p) => p.category === c.id && inHours(p.hours) && (!voucher || voucher.productIds.includes(p.id)))
          .sort((a, b) => a.sort - b.sort);
        if (!ps.length) return null;
        return (
          <section key={c.id}>
            <h3 className={`group-title cat-${c.id}`}>{c.label}</h3>
            <div className="pedir-list">
              {ps.map((p) => {
                const q = lines.filter((l) => l.productId === p.id).reduce((a, l) => a + l.qty, 0);
                return (
                  <button key={p.id} className={`pedir-item cat-${p.category} ${q ? 'has' : ''}`} onClick={() => (p.variants.length > 1 ? setPick(p) : add(p))} data-testid={`pedir-${p.id}`}>
                    <span>
                      <b>{p.name}</b>
                      {p.detail && <small className="muted"> {p.detail}</small>}
                    </span>
                    <span className="pedir-price">{voucher ? 'Cortesía' : money(p.price)}</span>
                    {q > 0 && <span className="tile-qty">{q}</span>}
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}
      {pick && (
        <div className="modal-bg" onClick={(e) => e.target === e.currentTarget && setPick(null)}>
          <div className="modal">
            <div className="modal-body">
              <h2>{pick.name}</h2>
              <div className="variant-list">
                {pick.variants.map((v) => (
                  <button key={v} className="btn variant" onClick={() => (add(pick, v), setPick(null))}>
                    {v}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
      {count > 0 && !blocked && (
        <div className="pedir-cart">
          <div className="pedir-lines">
            {lines.map((l, k) => {
              const p = menu?.products.find((x) => x.id === l.productId);
              if (!p) return null;
              return (
                <div key={k} className="pedir-line">
                  <span>
                    {p.name}
                    {l.variantLabel && <small className="muted"> · {l.variantLabel}</small>}
                  </span>
                  <span className="cl-qty">
                    <button className="btn qty" onClick={() => add(p, l.variantLabel, -1)} aria-label="Restar">
                      <Minus className="ic" size={16} />
                    </button>
                    <b>{l.qty}</b>
                    <button className="btn qty" onClick={() => add(p, l.variantLabel, 1)} aria-label="Sumar">
                      <Plus className="ic" size={16} />
                    </button>
                  </span>
                </div>
              );
            })}
          </div>
          <button className="btn primary huge" disabled={sending} onClick={send} data-testid="pedir-send">
            {voucher ? `Pedir ${plural(count)} · $0` : `Pedir · ${money(total)}`}
          </button>
        </div>
      )}
    </div>
  );
}
