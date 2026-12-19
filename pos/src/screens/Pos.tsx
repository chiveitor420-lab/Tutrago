import { Ban, Banknote, Check, CreditCard, Gift, Minus, Plus, QrCode, Smartphone } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from '../components/ui';
import { money } from '../lib/format';
import { cartLineKey, createSale, productAvailability, resolveCart, saveProduct, unitPriceFor, type CartLine } from '../lib/store';
import { api, type QrOrder } from '../lib/cloud';
import { COURTESY_STOCK_FLOOR, formatHours, inHours } from '../lib/voyant';
import { CashModal, CourtesyModal, flushTakes, loadMpPending, MpModal, QrOrdersModal, queueTake, useQrOrders } from './PosModals';
import { uid } from '../lib/db';
import { CATEGORIES, methodLabel, PAY_METHODS, ticketLabel, type Category, type Courtesy, type PayMethod, type Product, type Sale, type SaleMethod, type Tarifa } from '../lib/types';

const QR_KEY = 'tt-cart-qr';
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
  const { shift, products, user, settings, reload, printSale, toast, feedback, publishCatalog, afterSale, remaining, stock } = useApp();
  // si quedó un cobro MP abierto (recarga, corte), se retoma al volver
  const [modal, setModal] = useState<null | 'cash' | 'mp' | 'qr' | 'courtesy'>(() => (loadMpPending() && loadCart().length ? 'mp' : null));
  const [qrOrder, setQrOrder] = useState<QrOrder | null>(() => {
    try {
      return JSON.parse(localStorage.getItem(QR_KEY) ?? 'null');
    } catch {
      return null;
    }
  });
  useEffect(() => localStorage.setItem(QR_KEY, JSON.stringify(qrOrder)), [qrOrder]);
  const cloudOn = settings.cloudEnabled && !!settings.apiKey;
  const qr = useQrOrders(cloudOn && settings.qrOrdersEnabled && !!shift);
  const [cat, setCat] = useState<Category | 'all'>('all');
  const [cart, setCart] = useState<CartLine[]>(loadCart);
  // tarifa activa: NO se persiste en localStorage (arranca en GENERAL salvo que todo el carrito guardado sea vaso)
  const [tarifa, setTarifa] = useState<Tarifa>(() => {
    const initial = loadCart();
    return initial.length > 0 && initial.every((l) => l.tarifa === 'vaso_voyant') ? 'vaso_voyant' : 'general';
  });
  const [now, setNow] = useState(() => new Date());
  const [picker, setPicker] = useState<Product | null>(null);
  const [soldOutMode, setSoldOutMode] = useState(false);
  const [paying, setPaying] = useState(false);
  const payingRef = useRef(false); // bloqueo inmediato contra doble toque
  const [flash, setFlash] = useState<Sale | null>(null);

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(t);
  }, []);

  // el pedido en curso sobrevive a una recarga
  useEffect(() => localStorage.setItem(CART_KEY, JSON.stringify(cart)), [cart]);

  // cuando el carrito queda vacío vuelve automáticamente a GENERAL (FREE)
  useEffect(() => {
    if (cart.length === 0) setTarifa('general');
  }, [cart.length]);

  const items = useMemo(() => resolveCart(cart, products), [cart, products]);
  /** Pedido de cortesía cargado desde el celular: $0, no se puede editar ni cobrar. */
  const freeOrder = qrOrder?.courtesy ? qrOrder : null;
  const listTotal = items.reduce((a, i) => a + (i.unitPrice + (i.discount ?? 0)) * i.qty, 0);
  const cartTotal = items.reduce((a, i) => a + i.unitPrice * i.qty, 0);
  const cartDiscount = freeOrder ? 0 : items.reduce((a, i) => a + (i.discount ?? 0) * i.qty, 0);
  const total = freeOrder ? 0 : cartTotal;
  const count = items.reduce((a, i) => a + i.qty, 0);
  const qtyByProduct = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of cart) m.set(l.productId, (m.get(l.productId) ?? 0) + l.qty);
    return m;
  }, [cart]);

  const add = (productId: string, variantLabel?: string, delta = 1, t: Tarifa = tarifa) => {
    const p = products.find((x) => x.id === productId);
    const effTarifa: Tarifa = p && t === 'vaso_voyant' && typeof p.priceVaso === 'number' ? 'vaso_voyant' : 'general';
    const key = cartLineKey(productId, variantLabel, effTarifa);
    setCart((c) => {
      const ex = c.find((l) => l.key === key);
      if (!ex) return delta > 0 ? [...c, { key, productId, variantLabel, qty: delta, tarifa: effTarifa }] : c;
      return c.map((l) => (l.key === key ? { ...l, qty: l.qty + delta } : l)).filter((l) => l.qty > 0);
    });
  };

  /** Cambia el modo global y actualiza todas las líneas del carrito fusionando duplicados. */
  const switchTarifa = useCallback(
    (next: Tarifa) => {
      if (freeOrder) return;
      setTarifa(next);
      setCart((cur) => {
        const merged = new Map<string, CartLine>();
        for (const l of cur) {
          const p = products.find((x) => x.id === l.productId);
          const eff: Tarifa = p && next === 'vaso_voyant' && typeof p.priceVaso === 'number' ? 'vaso_voyant' : 'general';
          const key = cartLineKey(l.productId, l.variantLabel, eff);
          const ex = merged.get(key);
          if (ex) ex.qty += l.qty;
          else merged.set(key, { ...l, key, tarifa: eff });
        }
        return [...merged.values()];
      });
    },
    [freeOrder, products]
  );

  /** Pasa 1 unidad de una línea a la otra tarifa (para pedidos mixtos). */
  const flipOneUnit = (line: CartLine) => {
    if (freeOrder) return;
    const p = products.find((x) => x.id === line.productId);
    if (!p || typeof p.priceVaso !== 'number') return;
    const curT: Tarifa = line.tarifa === 'vaso_voyant' ? 'vaso_voyant' : 'general';
    const otherT: Tarifa = curT === 'vaso_voyant' ? 'general' : 'vaso_voyant';
    const otherKey = cartLineKey(line.productId, line.variantLabel, otherT);
    setCart((cur) => {
      const next = cur
        .map((l) => (l.key === line.key ? { ...l, qty: l.qty - 1 } : l))
        .filter((l) => l.qty > 0);
      const ex = next.find((l) => l.key === otherKey);
      if (ex) return next.map((l) => (l.key === otherKey ? { ...l, qty: l.qty + 1 } : l));
      return [...next, { key: otherKey, productId: line.productId, variantLabel: line.variantLabel, qty: 1, tarifa: otherT }];
    });
  };

  const tapProduct = async (p: Product) => {
    if (soldOutMode) {
      await saveProduct({ ...p, available: !p.available });
      await reload();
      publishCatalog();
      toast({ kind: p.available ? 'info' : 'ok', text: `${p.name}: ${p.available ? 'AGOTADO' : 'disponible otra vez'}` });
      return;
    }
    if (freeOrder) {
      feedback(false);
      return toast({ kind: 'info', text: `Es una cortesía de ${freeOrder.courtesy!.name}: no se pueden sumar productos. Vaciá para volver a vender.` });
    }
    if (!p.available) return feedback(false);
    if (p.hours && !inHours(p.hours, now)) {
      feedback(false);
      return toast({ kind: 'info', text: `${p.name}: sólo de ${formatHours(p.hours)}` });
    }
    if (productAvailability(p, remaining) <= 0) toast({ kind: 'info', text: `Ojo: según el stock no queda ${p.name}. Revisá en Stock.` });
    if (p.variants.length > 1) return setPicker(p);
    add(p.id, p.variants[0]?.label || undefined);
  };

  const commit = useCallback(
    async (method: SaleMethod, extra: { mpPaymentId?: string; cashGiven?: number; courtesy?: Courtesy } = {}): Promise<Sale | undefined> => {
      if (!shift || !user || payingRef.current) return;
      if (!items.length) return void feedback(false);
      if (qrOrder?.courtesy && method !== 'cortesia') return void feedback(false);
      payingRef.current = true;
      setPaying(true);
      setModal(null);
      try {
        const sale = await createSale(shift.id, items, method, user, shift.operator, {
          device: settings.deviceCode || undefined,
          qrOrderId: qrOrder?.id,
          ...extra,
        });
        if (qrOrder) {
          // se avisa "cobrado"; si no hay red queda en cola y se reintenta solo
          queueTake(qrOrder.id, ticketLabel(sale));
          flushTakes(settings).then(() => qr.refresh());
          setQrOrder(null);
        }
        setCart([]);
        setTarifa('general');
        feedback(true);
        setFlash(sale);
        const hasChange = sale.cashGiven !== undefined && sale.cashGiven > sale.total;
        setTimeout(() => setFlash((f) => (f?.id === sale.id ? null : f)), hasChange ? 3500 : 1600);
        await reload();
        if (settings.autoPrint) printSale(sale);
        afterSale();
        return sale;
      } catch (e: any) {
        feedback(false);
        toast({ kind: 'error', text: `No se guardó la venta: ${e.message}` });
      } finally {
        payingRef.current = false;
        setPaying(false);
      }
    },
    [shift, user, items, settings, qrOrder, qr, reload, printSale, toast, feedback, afterSale]
  );

  /** Botón de medio de pago: efectivo puede pedir vuelto; MP puede generar QR. */
  const pay = useCallback(
    (method: PayMethod) => {
      if (!items.length || payingRef.current) return feedback(false);
      if (qrOrder?.courtesy) return feedback(false); // las cortesías no se cobran
      if (method === 'efectivo' && settings.cashChange) return setModal('cash');
      if (method === 'mp' && cloudOn && settings.mpEnabled) return setModal('mp');
      commit(method);
    },
    [items, qrOrder, settings.cashChange, settings.mpEnabled, cloudOn, commit, feedback]
  );

  /** Si según el stock de esta caja no alcanza, se pregunta antes de entregar una cortesía. */
  const stockOk = () => {
    const short = cart.map((l) => products.find((p) => p.id === l.productId)).filter((p) => p && productAvailability(p, remaining) <= 0) as Product[];
    return !short.length || confirm(`Según el stock no queda ${short.map((p) => p.name).join(', ')}. ¿Entregar la cortesía igual?`);
  };

  /** Protección de piso de stock (ej. Agua Mineral < 200 bloquea cortesías). */
  const floorOk = () => {
    for (const it of items) {
      for (const c of it.components) {
        const floor = COURTESY_STOCK_FLOOR[c.item];
        const left = remaining[c.item];
        if (floor !== undefined && left !== undefined && left < floor) {
          feedback(false);
          toast({ kind: 'error', text: `${c.item} bloqueada para cortesías: quedan ${left} (< ${floor}). Sólo venta paga.` });
          return false;
        }
      }
    }
    return true;
  };

  /** Pedido de cortesía del celular: se entrega sin cobrar (el crédito ya se descontó al pedir). */
  const deliverFree = () => {
    const c = qrOrder?.courtesy;
    if (!c || !stockOk()) return;
    commit('cortesia', { courtesy: { source: 'pedir', name: c.name, code: c.code, voucherId: c.voucherId, redemptionId: c.redemptionId } });
  };

  /** Cortesía en el mostrador con el código de la persona: se descuenta en la nube y recién ahí se registra. */
  const courtesyByCode = async (code: string) => {
    if (!floorOk()) return;
    if (!stockOk()) return;
    const id = 'pos-' + uid();
    let r: { redemptionId: string; voucher: { id: string; name: string; code: string; quota: number; used: number } };
    try {
      r = await api(settings, 'vouchers/redeem', { method: 'POST', json: { id, code, items: cart.map((l) => ({ productId: l.productId, qty: l.qty, variantLabel: l.variantLabel })) } });
    } catch (e: any) {
      // si se cortó la red no sabemos si se descontó: se devuelve por las dudas
      if (!e.status) api(settings, 'vouchers/refund', { method: 'POST', json: { id } }).catch(() => {});
      throw e;
    }
    const sale = await commit('cortesia', { courtesy: { source: 'pos-codigo', name: r.voucher.name, code: r.voucher.code, voucherId: r.voucher.id, redemptionId: r.redemptionId } });
    if (!sale) {
      api(settings, 'vouchers/refund', { method: 'POST', json: { id } }).catch(() => {});
      return;
    }
    const left = r.voucher.quota - r.voucher.used;
    toast({ kind: 'ok', text: `Cortesía para ${r.voucher.name}: le ${left === 1 ? 'queda 1' : `quedan ${left}`}` });
  };

  const courtesyByAdmin = async (name: string, admin: string) => {
    if (!floorOk()) return;
    if (!stockOk()) return;
    await commit('cortesia', { courtesy: { source: 'pos-admin', name, authorizedBy: admin } });
  };

  const loadQrOrder = async (o: QrOrder) => {
    const missing = o.items.filter((i) => !products.some((p) => p.id === i.productId && p.available));
    if (missing.length) return toast({ kind: 'error', text: `El pedido ${o.code} tiene productos que no están disponibles en esta caja: ${missing.map((m) => m.name).join(', ')}` });
    if (cart.length && !confirm('Hay un pedido cargado en la caja. ¿Reemplazarlo por el pedido QR?')) return;
    try {
      // se reserva para esta caja: ninguna otra lo puede cobrar
      await api(settings, 'orders/claim', { method: 'POST', json: { id: o.id, device: settings.deviceCode || settings.deviceName } });
    } catch (e: any) {
      qr.refresh();
      return toast({ kind: 'error', text: e.message });
    }
    if (qrOrder && qrOrder.id !== o.id) api(settings, 'orders/release', { method: 'POST', json: { id: qrOrder.id } }).catch(() => {});
    const lines = o.items.map((i) => ({ key: cartLineKey(i.productId, i.variantLabel), productId: i.productId, qty: i.qty, variantLabel: i.variantLabel }));
    const localTotal = resolveCart(lines, products).reduce((a, i) => a + i.unitPrice * i.qty, 0);
    if (!o.courtesy && localTotal !== o.total)
      toast({ kind: 'info', sticky: true, text: `Ojo: el cliente vio ${money(o.total)} y en esta caja da ${money(localTotal)} (precios distintos). Cobrá lo que corresponda y publicá la carta.` });
    setCart(lines);
    setQrOrder(o);
    setModal(null);
    qr.refresh();
  };

  // si el pedido QR se vacía sin cobrar, se libera para que lo cobre cualquiera
  useEffect(() => {
    if (cart.length === 0 && qrOrder && !payingRef.current) {
      api(settings, 'orders/release', { method: 'POST', json: { id: qrOrder.id } }).catch(() => {});
      setQrOrder(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cart.length]);

  // atajos de teclado para notebook: F1/F2/F3 cobran, F4 alterna tarifa, Esc vacía
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT' || picker || modal) return;
      if (e.key === 'F1') (e.preventDefault(), pay('efectivo'));
      else if (e.key === 'F2') (e.preventDefault(), pay('mp'));
      else if (e.key === 'F3') (e.preventDefault(), pay('tarjeta'));
      else if (e.key === 'F4') (e.preventDefault(), switchTarifa(tarifa === 'general' ? 'vaso_voyant' : 'general'));
      else if (e.key === 'Escape') setCart([]);
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [pay, picker, modal, tarifa, switchTarifa]);

  if (!shift) return <OpenShift />;

  const visible = products.filter((p) => cat === 'all' || p.category === cat);
  const groups = cat === 'all' ? CATEGORIES.map((c) => ({ ...c, items: visible.filter((p) => p.category === c.id) })) : [{ ...CATEGORIES.find((c) => c.id === cat)!, items: visible }];

  return (
    <div className={`pos ${soldOutMode ? 'soldout-mode' : ''} ${tarifa === 'vaso_voyant' && !freeOrder ? 'tarifa-vaso' : ''}`}>
      <section className="catalog">
        <div className="tarifa-switch" role="radiogroup" aria-label="Tarifa">
          <button
            type="button"
            role="radio"
            aria-checked={tarifa === 'general'}
            disabled={!!freeOrder}
            className={`tarifa-btn general ${tarifa === 'general' ? 'active' : ''}`}
            onClick={() => switchTarifa('general')}
            data-testid="tarifa-general"
          >
            <b>GENERAL (FREE)</b>
            <small>precio de lista</small>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={tarifa === 'vaso_voyant'}
            disabled={!!freeOrder}
            className={`tarifa-btn vaso ${tarifa === 'vaso_voyant' ? 'active' : ''}`}
            onClick={() => switchTarifa('vaso_voyant')}
            data-testid="tarifa-vaso"
          >
            <b>CON VASO / STAFF</b>
            <small>vaso Voyant en mano · pulsera Staff/Anticipada</small>
          </button>
        </div>
        <div className="cats">
          <button className={`cat ${cat === 'all' ? 'active' : ''}`} onClick={() => setCat('all')}>
            Todo
          </button>
          {CATEGORIES.map((c) => (
            <button key={c.id} className={`cat cat-${c.id} ${cat === c.id ? 'active' : ''}`} onClick={() => setCat(c.id)} data-testid={`cat-${c.id}`}>
              {c.label}
            </button>
          ))}
          {cloudOn && settings.qrOrdersEnabled && (
            <button className={`cat qr-toggle ${qr.orders.length ? 'pulse' : ''}`} onClick={() => setModal('qr')} data-testid="qr-orders">
              <Smartphone className="ic" size={15} />
              Pedidos QR ({qr.orders.length})
            </button>
          )}
          <button className={`cat soldout-toggle ${soldOutMode ? 'active' : ''}`} onClick={() => setSoldOutMode((v) => !v)} data-testid="soldout-toggle">
            {soldOutMode ? <Check className="ic" size={15} /> : <Ban className="ic" size={15} />}
            {soldOutMode ? 'Listo' : 'Agotar…'}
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
                      const avail = productAvailability(p, remaining);
                      const variants = p.variants.length ? p.variants : [{ label: '', components: [{ item: p.name, qty: 1 }] }];
                      const low = variants.some((v) => v.components.some((c) => remaining[c.item] !== undefined && remaining[c.item] <= (stock[c.item]?.alert ?? 0)));
                      const pr = unitPriceFor(p, tarifa);
                      const outHours = !!p.hours && !inHours(p.hours, now);
                      return (
                        <button
                          key={p.id}
                          className={`tile cat-${p.category} ${p.available ? '' : 'out'} ${outHours && p.available ? 'out-hours' : ''} ${q ? 'has' : ''}`}
                          onClick={() => tapProduct(p)}
                          data-testid={`tile-${p.id}`}
                        >
                          <span className="tile-name">{p.name}</span>
                          {p.detail && <span className="tile-detail">{p.detail}</span>}
                          <span className="tile-price">
                            {money(pr.unitPrice)}
                            {tarifa === 'vaso_voyant' && pr.discount > 0 && <s>{money(p.price)}</s>}
                            {tarifa === 'vaso_voyant' && typeof p.priceVaso !== 'number' && <small className="tile-nodisc"> sin desc.</small>}
                          </span>
                          {q > 0 && <span className="tile-qty">{q}</span>}
                          {!p.available && <span className="tile-out">AGOTADO</span>}
                          {p.available && outHours && <span className="tile-out hours">FUERA DE HORARIO</span>}
                          {p.variants.length > 1 && <span className="tile-choice">elegir</span>}
                          {p.available && !outHours && avail !== Infinity && (avail <= 0 || low) && (
                            <span className={`tile-stock ${avail <= 0 ? 'none' : ''}`} data-testid={`stock-${p.id}`}>
                              {avail <= 0 ? 'SIN STOCK' : `quedan ${avail}`}
                            </span>
                          )}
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
          <h2>
            Pedido {count > 0 && <span className="muted">· {count} u.</span>}
            {qrOrder && <span className="tag qr-tag">QR {qrOrder.code}</span>}
            {freeOrder && (
              <span className="tag courtesy-tag" data-testid="cart-courtesy">
                CORTESÍA · {freeOrder.courtesy!.name}
              </span>
            )}
            {!freeOrder && tarifa === 'vaso_voyant' && (
              <span className="tag vaso-tag" data-testid="cart-vaso">
                CON VASO
              </span>
            )}
          </h2>
          {cart.length > 0 && (
            <button className="btn ghost small" onClick={() => setCart([])} data-testid="cart-clear">
              Vaciar
            </button>
          )}
        </div>
        <div className="cart-lines" data-testid="cart-lines">
          {!items.length && <p className="muted empty">Tocá las bebidas para sumarlas.</p>}
          {cart.map((l) => {
            const p = products.find((x) => x.id === l.productId);
            if (!p || l.qty <= 0) return null;
            const lineTarifa: Tarifa = l.tarifa === 'vaso_voyant' && typeof p.priceVaso === 'number' ? 'vaso_voyant' : 'general';
            const pr = unitPriceFor(p, lineTarifa);
            const hasVaso = typeof p.priceVaso === 'number';
            return (
              <div key={l.key} className="cart-line">
                <div className="cl-name">
                  <b>{p.name}</b>
                  {l.variantLabel && <small>{l.variantLabel}</small>}
                </div>
                {freeOrder ? (
                  <div className="cl-qty">
                    <span>{l.qty}</span>
                  </div>
                ) : (
                  <div className="cl-qty-wrap">
                    <div className="cl-qty">
                      <button className="btn qty" onClick={() => add(l.productId, l.variantLabel, -1, lineTarifa)} aria-label="Restar">
                        <Minus className="ic" size={16} />
                      </button>
                      <span>{l.qty}</span>
                      <button className="btn qty" onClick={() => add(l.productId, l.variantLabel, 1, lineTarifa)} aria-label="Sumar">
                        <Plus className="ic" size={16} />
                      </button>
                    </div>
                    {hasVaso && (
                      <button
                        type="button"
                        className={`line-tarifa ${lineTarifa === 'vaso_voyant' ? 'vaso' : ''}`}
                        onClick={() => flipOneUnit(l)}
                        title="Pasar 1 unidad a la otra tarifa"
                        data-testid={`line-tarifa-${l.productId}-${lineTarifa}`}
                      >
                        {lineTarifa === 'vaso_voyant' ? 'VASO' : 'GRAL'}
                      </button>
                    )}
                  </div>
                )}
                <div className="cl-sub">{money(freeOrder ? 0 : pr.unitPrice * l.qty)}</div>
              </div>
            );
          })}
        </div>
        <div className="cart-total">
          <span>
            TOTAL
            {freeOrder && <small className="muted"> · valor carta {money(listTotal)}</small>}
            {!freeOrder && cartDiscount > 0 && (
              <small className="vaso-disc" data-testid="cart-discount">
                {' '}· Beneficio vaso −{money(cartDiscount)}
              </small>
            )}
          </span>
          <b data-testid="cart-total">{money(total)}</b>
        </div>
        {freeOrder ? (
          <div className="pay-buttons">
            <button className="btn pay pay-cortesia" disabled={!items.length || paying} onClick={deliverFree} data-testid="deliver-courtesy">
              <PayIcon method="cortesia" />
              <span>
                <span className="pay-label">Entregar cortesía ($0)</span>
                <span className="pay-hint">imprime la comanda · no se cobra</span>
              </span>
            </button>
          </div>
        ) : (
        <div className="pay-buttons">
          {PAY_METHODS.map((m, i) => (
            <button
              key={m.id}
              className={`btn pay pay-${m.id}`}
              disabled={!items.length || paying}
              onClick={() => pay(m.id)}
              data-testid={`pay-${m.id}`}
            >
              <PayIcon method={m.id} />
              <span>
                <span className="pay-label">{PAY_TEXT[m.id]}</span>
                <span className="pay-hint">cobrar e imprimir</span>
              </span>
              <kbd className="pay-key">F{i + 1}</kbd>
            </button>
          ))}
          {!qrOrder && (
            <button className="btn courtesy-btn" disabled={!items.length || paying} onClick={() => setModal('courtesy')} data-testid="pay-cortesia">
              <Gift className="ic" size={16} />
              Cortesía ($0)
            </button>
          )}
        </div>
        )}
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

      {modal === 'cash' && <CashModal total={total} onClose={() => setModal(null)} onConfirm={(given) => commit('efectivo', { cashGiven: given })} />}
      {modal === 'mp' && (
        <MpModal total={total} onClose={() => setModal(null)} onPaid={(id) => commit('mp', { mpPaymentId: id })} onManual={() => commit('mp')} />
      )}
      {modal === 'courtesy' && (
        <CourtesyModal
          items={items}
          cloudOn={cloudOn}
          onClose={() => setModal(null)}
          onCode={async (code) => {
            await courtesyByCode(code);
          }}
          onAdmin={(name, admin) => {
            setModal(null);
            courtesyByAdmin(name, admin);
          }}
        />
      )}
      {modal === 'qr' && (
        <QrOrdersModal
          orders={qr.orders}
          error={qr.error}
          onClose={() => setModal(null)}
          onLoad={loadQrOrder}
          onCancel={async (o) => {
            try {
              await api(settings, 'orders/cancel', { method: 'POST', json: { id: o.id } });
              await qr.refresh();
            } catch (e: any) {
              toast({ kind: 'error', text: e.message });
            }
          }}
        />
      )}

      {flash && (
        <div className={`flash pay-${flash.method}`} style={{ animationDuration: flash.cashGiven !== undefined && flash.cashGiven > flash.total ? '3.5s' : undefined }} onClick={() => setFlash(null)} data-testid="flash">
          <div className="flash-check">
            <Check className="ic" size={32} strokeWidth={2.5} />
          </div>
          <div className="flash-no">#{ticketLabel(flash)}</div>
          <div className="flash-total">{money(flash.total)}</div>
          {flash.discount !== undefined && flash.discount > 0 && (
            <div className="flash-disc">Beneficio vaso −{money(flash.discount)}</div>
          )}
          <div className="flash-method">
            <PayIcon method={flash.method} size={18} />
            {flash.method === 'cortesia' ? `Cortesía · ${flash.courtesy?.name ?? ''} · Entregar` : `${methodLabel(flash.method)} · Cobrado`}
          </div>
          {flash.cashGiven !== undefined && flash.cashGiven > flash.total && (
            <div className="flash-change" data-testid="flash-change">VUELTO {money(flash.cashGiven - flash.total)}</div>
          )}
        </div>
      )}
    </div>
  );
}

function PayIcon({ method, size = 22 }: { method: SaleMethod; size?: number }) {
  const I = method === 'cortesia' ? Gift : method === 'efectivo' ? Banknote : method === 'mp' ? QrCode : CreditCard;
  return <I className="ic" size={size} strokeWidth={1.75} />;
}

const PAY_TEXT: Record<PayMethod, string> = { efectivo: 'Efectivo', mp: 'MP QR', tarjeta: 'Posnet' };
