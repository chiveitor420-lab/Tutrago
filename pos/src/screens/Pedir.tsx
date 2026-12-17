import { CheckCircle2, Minus, Plus } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { money } from '../lib/format';
import { CATEGORIES } from '../lib/types';

interface MenuItem {
  id: string;
  name: string;
  detail?: string;
  category: string;
  price: number;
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
  status: 'pending' | 'taken' | 'cancelled';
  items: { name: string; qty: number; variantLabel?: string }[];
}

const ORDER_KEY = 'tt-my-order';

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

  const loadMenu = () =>
    call<any>('public/menu')
      .then((m) => (setMenu(m), setErr(undefined)))
      .catch((e) => setErr(e.message));

  useEffect(() => {
    loadMenu();
    const saved = localStorage.getItem(ORDER_KEY);
    if (saved) call<Order>(`public/order?id=${saved}`).then(setOrder).catch(() => localStorage.removeItem(ORDER_KEY));
  }, []);

  // seguir el estado del pedido
  useEffect(() => {
    if (!order || order.status !== 'pending') return;
    const t = setInterval(() => call<Order>(`public/order?id=${order.id}`).then(setOrder).catch(() => {}), 5000);
    return () => clearInterval(t);
  }, [order]);

  const total = useMemo(() => lines.reduce((a, l) => a + (menu?.products.find((p) => p.id === l.productId)?.price ?? 0) * l.qty, 0), [lines, menu]);
  const count = lines.reduce((a, l) => a + l.qty, 0);

  const add = (p: MenuItem, variantLabel?: string, d = 1) =>
    setLines((ls) => {
      const ex = ls.find((l) => l.productId === p.id && l.variantLabel === variantLabel);
      if (!ex) return d > 0 ? [...ls, { productId: p.id, qty: d, variantLabel }] : ls;
      return ls.map((l) => (l === ex ? { ...l, qty: Math.min(20, l.qty + d) } : l)).filter((l) => l.qty > 0);
    });

  const send = async () => {
    setSending(true);
    try {
      const o = await call<Order>('public/order', { method: 'POST', body: JSON.stringify({ items: lines }) });
      localStorage.setItem(ORDER_KEY, o.id);
      setOrder(o);
      setLines([]);
    } catch (e: any) {
      setErr(e.message);
      loadMenu();
    } finally {
      setSending(false);
    }
  };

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
          {order.status === 'cancelled' && <h2>El pedido {order.code} se canceló. Podés hacer otro.</h2>}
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
        <p className="muted">Armá tu pedido, te damos un código y pagás/retirás en la barra.</p>
      </header>
      {err && <div className="banner warn">{err}</div>}
      {!menu && !err && <p className="muted center">Cargando carta…</p>}
      {menu && !menu.products.length && <p className="muted center">La carta todavía no está disponible.</p>}
      {CATEGORIES.map((c) => {
        const ps = (menu?.products ?? []).filter((p) => p.category === c.id).sort((a, b) => a.sort - b.sort);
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
                    <span className="pedir-price">{money(p.price)}</span>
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
      {count > 0 && (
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
            Pedir · {money(total)}
          </button>
        </div>
      )}
    </div>
  );
}
