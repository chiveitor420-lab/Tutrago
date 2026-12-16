import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from '../components/ui';
import { money, ticketStr } from '../lib/format';
import { cartLineKey, createSale, resolveCart, saveProduct, type CartLine } from '../lib/store';
import { CATEGORIES, PAY_METHODS, type Category, type PayMethod, type Product, type Sale } from '../lib/types';
import { useApp } from '../state';
import { OpenShift } from './OpenShift';

const CART_KEY = 'tt-cart';

function loadCart(): CartLine[] {
  try {
    return JSON.parse(localStorage.getItem(CART_KEY) ?? '[]');
  } catch {
    return [];
  }
}

export function Pos() {
  const { shift, products, user, settings, reload, printSale, toast, feedback } = useApp();
  const [cat, setCat] = useState<Category | 'all'>('all');
  const [cart, setCart] = useState<CartLine[]>(loadCart);
  const [picker, setPicker] = useState<Product | null>(null);
  const [soldOutMode, setSoldOutMode] = useState(false);
  const [paying, setPaying] = useState(false);
  const payingRef = useRef(false); // bloqueo inmediato contra doble toque
  const [flash, setFlash] = useState<Sale | null>(null);

  // el pedido en curso sobrevive a una recarga
  useEffect(() => localStorage.setItem(CART_KEY, JSON.stringify(cart)), [cart]);

  const items = useMemo(() => resolveCart(cart, products), [cart, products]);
  const total = items.reduce((a, i) => a + i.unitPrice * i.qty, 0);
  const count = items.reduce((a, i) => a + i.qty, 0);
  const qtyByProduct = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of cart) m.set(l.productId, (m.get(l.productId) ?? 0) + l.qty);
    return m;
  }, [cart]);

  const add = (productId: string, variantLabel?: string, delta = 1) => {
    const key = cartLineKey(productId, variantLabel);
    setCart((c) => {
      const ex = c.find((l) => l.key === key);
      if (!ex) return delta > 0 ? [...c, { key, productId, variantLabel, qty: delta }] : c;
      return c.map((l) => (l.key === key ? { ...l, qty: l.qty + delta } : l)).filter((l) => l.qty > 0);
    });
  };

  const tapProduct = async (p: Product) => {
    if (soldOutMode) {
      await saveProduct({ ...p, available: !p.available });
      await reload();
      toast({ kind: p.available ? 'info' : 'ok', text: `${p.name}: ${p.available ? 'AGOTADO' : 'disponible otra vez'}` });
      return;
    }
    if (!p.available) return feedback(false);
    if (p.variants.length > 1) return setPicker(p);
    add(p.id, p.variants[0]?.label || undefined);
  };

  const pay = useCallback(
    async (method: PayMethod) => {
      if (!shift || !user || payingRef.current) return;
      if (!items.length) return feedback(false);
      payingRef.current = true;
      setPaying(true);
      try {
        const sale = await createSale(shift.id, items, method, user, shift.operator);
        setCart([]);
        feedback(true);
        setFlash(sale);
        setTimeout(() => setFlash((f) => (f?.id === sale.id ? null : f)), 1600);
        await reload();
        if (settings.autoPrint) printSale(sale);
      } catch (e: any) {
        feedback(false);
        toast({ kind: 'error', text: `No se guardó la venta: ${e.message}` });
      } finally {
        payingRef.current = false;
        setPaying(false);
      }
    },
    [shift, user, items, settings.autoPrint, reload, printSale, toast, feedback]
  );

  // atajos de teclado para notebook: F1/F2/F3 cobran, Esc vacía
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT' || picker) return;
      if (e.key === 'F1') (e.preventDefault(), pay('efectivo'));
      else if (e.key === 'F2') (e.preventDefault(), pay('mp'));
      else if (e.key === 'F3') (e.preventDefault(), pay('tarjeta'));
      else if (e.key === 'Escape') setCart([]);
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [pay, picker]);

  if (!shift) return <OpenShift />;

  const visible = products.filter((p) => cat === 'all' || p.category === cat);
  const groups = cat === 'all' ? CATEGORIES.map((c) => ({ ...c, items: visible.filter((p) => p.category === c.id) })) : [{ ...CATEGORIES.find((c) => c.id === cat)!, items: visible }];

  return (
    <div className={`pos ${soldOutMode ? 'soldout-mode' : ''}`}>
      <section className="catalog">
        <div className="cats">
          <button className={`cat ${cat === 'all' ? 'active' : ''}`} onClick={() => setCat('all')}>
            Todo
          </button>
          {CATEGORIES.map((c) => (
            <button key={c.id} className={`cat cat-${c.id} ${cat === c.id ? 'active' : ''}`} onClick={() => setCat(c.id)} data-testid={`cat-${c.id}`}>
              {c.label}
            </button>
          ))}
          <button className={`cat soldout-toggle ${soldOutMode ? 'active' : ''}`} onClick={() => setSoldOutMode((v) => !v)} data-testid="soldout-toggle">
            {soldOutMode ? '✓ Listo' : 'Agotar…'}
          </button>
        </div>
        {soldOutMode && <div className="banner warn">Modo agotar: tocá un producto para marcarlo AGOTADO o volver a habilitarlo.</div>}
        <div className="grid-scroll">
          {groups.map(
            (g) =>
              g.items.length > 0 && (
                <div key={g.id} className="group">
                  {cat === 'all' && <h3 className={`group-title cat-${g.id}`}>{g.label}</h3>}
                  <div className="grid">
                    {g.items.map((p) => {
                      const q = qtyByProduct.get(p.id) ?? 0;
                      return (
                        <button
                          key={p.id}
                          className={`tile cat-${p.category} ${p.available ? '' : 'out'} ${q ? 'has' : ''}`}
                          onClick={() => tapProduct(p)}
                          data-testid={`tile-${p.id}`}
                        >
                          <span className="tile-name">{p.name}</span>
                          {p.detail && <span className="tile-detail">{p.detail}</span>}
                          <span className="tile-price">{money(p.price)}</span>
                          {q > 0 && <span className="tile-qty">{q}</span>}
                          {!p.available && <span className="tile-out">AGOTADO</span>}
                          {p.variants.length > 1 && <span className="tile-choice">elegir</span>}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )
          )}
        </div>
      </section>

      <aside className="cart">
        <div className="cart-head">
          <h2>Pedido {count > 0 && <span className="muted">· {count} u.</span>}</h2>
          {cart.length > 0 && (
            <button className="btn ghost small" onClick={() => setCart([])} data-testid="cart-clear">
              Vaciar
            </button>
          )}
        </div>
        <div className="cart-lines" data-testid="cart-lines">
          {!items.length && <p className="muted empty">Tocá las bebidas para sumarlas.</p>}
          {cart.map((l) => {
            const it = items.find((i) => i.productId === l.productId && (i.variantLabel ?? '') === (l.variantLabel ?? ''));
            if (!it) return null;
            return (
              <div key={l.key} className="cart-line">
                <div className="cl-name">
                  <b>{it.name}</b>
                  {it.variantLabel && <small>{it.variantLabel}</small>}
                </div>
                <div className="cl-qty">
                  <button className="btn qty" onClick={() => add(l.productId, l.variantLabel, -1)} aria-label="Restar">
                    −
                  </button>
                  <span>{l.qty}</span>
                  <button className="btn qty" onClick={() => add(l.productId, l.variantLabel, 1)} aria-label="Sumar">
                    +
                  </button>
                </div>
                <div className="cl-sub">{money(it.unitPrice * it.qty)}</div>
              </div>
            );
          })}
        </div>
        <div className="cart-total">
          <span>TOTAL</span>
          <b data-testid="cart-total">{money(total)}</b>
        </div>
        <div className="pay-buttons">
          {PAY_METHODS.map((m, i) => (
            <button
              key={m.id}
              className={`btn pay pay-${m.id}`}
              disabled={!items.length || paying}
              onClick={() => pay(m.id)}
              data-testid={`pay-${m.id}`}
            >
              <span className="pay-label">{m.short}</span>
              <span className="pay-hint">F{i + 1} · cobrar e imprimir</span>
            </button>
          ))}
        </div>
      </aside>

      {picker && (
        <Modal title={picker.name} onClose={() => setPicker(null)}>
          <div className="variant-list">
            {picker.variants.map((v) => (
              <button
                key={v.label}
                className={`btn variant cat-${picker.category}`}
                onClick={() => {
                  add(picker.id, v.label);
                  setPicker(null);
                }}
                data-testid={`variant-${v.label}`}
              >
                {v.label}
              </button>
            ))}
          </div>
        </Modal>
      )}

      {flash && (
        <div className={`flash pay-${flash.method}`} onClick={() => setFlash(null)} data-testid="flash">
          <div className="flash-no">#{ticketStr(flash.ticketNo)}</div>
          <div className="flash-total">{money(flash.total)}</div>
          <div className="flash-method">{PAY_METHODS.find((p) => p.id === flash.method)?.label} · COBRADO ✓</div>
        </div>
      )}
    </div>
  );
}
