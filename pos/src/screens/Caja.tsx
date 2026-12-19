import { Printer } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Modal, MoneyInput, PinPad, Stat } from '../components/ui';
import { download, salesCsv, stamp, summaryCsv } from '../lib/export';
import { money, signedMoney, time, dateTime } from '../lib/format';
import { receiptToText, zReceipt } from '../lib/receipt';
import { diff, summarize } from '../lib/report';
import { ORGANIZERS_NOTE } from '../lib/voyant';
import { addMovement, closeShift, loadShiftData, loadShifts, voidSale } from '../lib/store';
import { methodLabel, ticketLabel, type Counted, type Movement, type Sale, type Shift } from '../lib/types';
import { useApp } from '../state';
import { printHtml } from '../lib/printer';
import { HourBars } from '../components/HourBars';

export function Caja() {
  const { shift, sales, movements, user, settings } = useApp();
  const [closing, setClosing] = useState(false);
  const [closed, setClosed] = useState<Shift | null>(null);
  const blind = settings.blindCount && user?.role !== 'admin';

  if (closed) return <ClosedResult shift={closed} onDone={() => setClosed(null)} />;
  if (!shift) return <History />;

  return (
    <div className="page">
      <div className="page-head">
        <h1>
          Caja #{shift.number} <span className="muted">· {shift.operator} · desde {time(shift.openedAt)}</span>
        </h1>
        <button className="btn danger big" onClick={() => setClosing(true)} data-testid="close-shift">
          Cerrar caja / Arqueo
        </button>
      </div>
      {blind ? <BlindInfo sales={sales} /> : <ShiftReport shift={shift} sales={sales} movements={movements} />}
      <div className="two-col">
        <MovementsPanel />
        <SalesPanel />
      </div>
      {closing && (
        <CloseShiftModal
          onClose={() => setClosing(false)}
          onClosed={(s) => {
            setClosing(false);
            setClosed(s);
          }}
        />
      )}
    </div>
  );
}

function BlindInfo({ sales }: { sales: Sale[] }) {
  const valid = sales.filter((s) => !s.voided);
  const free = valid.filter((s) => s.method === 'cortesia');
  return (
    <div className="stats">
      <Stat label="Ventas" value={String(valid.length - free.length)} />
      {free.length > 0 && <Stat label="Cortesías" value={String(free.length)} sub="$0 · no suman a caja" tone="courtesy" />}
      <Stat label="Anuladas" value={String(sales.length - valid.length)} />
      <Stat label="Arqueo ciego" value="Activado" sub="Los totales se ven al cerrar la caja" tone="muted" />
    </div>
  );
}

export function ShiftReport({ shift, sales, movements }: { shift: Shift; sales: Sale[]; movements: Movement[] }) {
  const sum = useMemo(() => summarize(shift, sales, movements), [shift, sales, movements]);
  const d = shift.counted ? diff(shift.counted, sum.expected) : null;
  return (
    <div className="report" data-testid="shift-report">
      <div className="stats">
        <Stat label="Total vendido" value={money(sum.totalSales)} sub={`${sum.salesCount} ventas · promedio ${money(sum.avgTicket)}`} tone="accent" />
        <Stat label="Efectivo" value={money(sum.byMethod.efectivo.amount)} sub={`${sum.byMethod.efectivo.count} ventas`} tone="pay-efectivo" />
        <Stat label="Mercado Pago QR" value={money(sum.byMethod.mp.amount)} sub={`${sum.byMethod.mp.count} ventas`} tone="pay-mp" />
        <Stat label="Posnet / Tarjeta" value={money(sum.byMethod.tarjeta.amount)} sub={`${sum.byMethod.tarjeta.count} ventas`} tone="pay-tarjeta" />
        <Stat label="Efectivo esperado" value={money(sum.expected.efectivo)} sub={`fondo ${money(shift.openingCash)} + ing ${money(sum.ingresos)} − egr ${money(sum.egresos)}`} />
        <Stat label="Anuladas" value={String(sum.voidedCount)} sub={money(sum.voidedAmount)} tone={sum.voidedCount ? 'warn' : ''} />
        <Stat
          label="Cortesías entregadas"
          value={`${sum.courtesy.units} u.`}
          sub={`valor carta ${money(sum.courtesy.listValue)} · no suman a caja`}
          tone="courtesy"
        />
        <Stat
          label="Con Vaso/Staff"
          value={money(sum.byTarifa.vaso_voyant.amount)}
          sub={`${sum.byTarifa.vaso_voyant.units} u. · desc. ${money(sum.byTarifa.vaso_voyant.discount)}`}
          tone={sum.byTarifa.vaso_voyant.units ? 'warn' : ''}
        />
      </div>

      <div className="card">
        <h3>Ventas por hora</h3>
        <HourBars data={sum.byHour} />
      </div>

      {shift.counted && d && (
        <table className="table arqueo" data-testid="arqueo-table">
          <thead>
            <tr>
              <th>Medio</th>
              <th>Sistema</th>
              <th>Contado / acreditado</th>
              <th>Diferencia</th>
            </tr>
          </thead>
          <tbody>
            {(['efectivo', 'mp', 'tarjeta'] as const).map((k) => (
              <tr key={k}>
                <td>{methodLabel(k)}</td>
                <td>{money(sum.expected[k])}</td>
                <td>{money(shift.counted![k])}</td>
                <td className={d[k] === 0 ? 'ok' : d[k] > 0 ? 'warn' : 'bad'}>{signedMoney(d[k])}</td>
              </tr>
            ))}
            <tr className="total-row">
              <td>Total</td>
              <td>{money(sum.expected.efectivo + sum.expected.mp + sum.expected.tarjeta)}</td>
              <td>{money(shift.counted.efectivo + shift.counted.mp + shift.counted.tarjeta)}</td>
              <td data-testid="diff-total">{signedMoney(d.efectivo + d.mp + d.tarjeta)}</td>
            </tr>
          </tbody>
        </table>
      )}

      <div className="two-col">
        <div className="card">
          <h3>Unidades por producto</h3>
          <table className="table" data-testid="units-table">
            <tbody>
              {sum.byProduct.map((p) => (
                <tr key={p.name + p.variantLabel}>
                  <td className="num big">{p.qty}</td>
                  <td>
                    {p.name}
                    {p.variantLabel && <small className="muted"> · {p.variantLabel}</small>}
                  </td>
                  <td className="num">{money(p.amount)}</td>
                </tr>
              ))}
              {!sum.byProduct.length && (
                <tr>
                  <td className="muted">Sin ventas todavía</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="card">
          <h3>Unidades físicas para stock</h3>
          <p className="muted small">Promos desglosadas en sus bebidas, cortesías incluidas (para cruzar con botellas y latas).</p>
          <table className="table" data-testid="stock-table">
            <tbody>
              {sum.byItem.map((i) => (
                <tr key={i.item}>
                  <td className="num big">{i.qty}</td>
                  <td>{i.item}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {sum.courtesy.count > 0 && (
        <div className="card" data-testid="courtesy-report">
          <h3>
            Cortesías entregadas: {sum.courtesy.units} unidades <span className="muted">(valor carta {money(sum.courtesy.listValue)})</span>
          </h3>
          <p className="muted small">Total $0: no entran en Efectivo, MP ni Posnet, ni en el efectivo esperado. Sí descuentan stock.</p>
          <div className="two-col">
            <table className="table">
              <tbody>
                {sum.courtesy.byProduct.map((p) => (
                  <tr key={p.name + p.variantLabel}>
                    <td className="num big">{p.qty}</td>
                    <td>
                      {p.name}
                      {p.variantLabel && <small className="muted"> · {p.variantLabel}</small>}
                    </td>
                    <td className="num muted">{money(p.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <table className="table">
              <tbody>
                {sum.courtesy.byPerson.map((p) => (
                  <tr key={p.name}>
                    <td className="num big">{p.units}</td>
                    <td>{p.name}</td>
                    <td className="num muted">{money(p.listValue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function MovementsPanel() {
  const { shift, movements, user, reload, toast, feedback } = useApp();
  const [type, setType] = useState<Movement['type']>('egreso');
  const [amount, setAmount] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const submit = async () => {
    try {
      await addMovement(shift!.id, type, amount ?? 0, reason, user!.name);
      feedback(true);
      toast({ kind: 'ok', text: `${type === 'egreso' ? 'Egreso' : 'Ingreso'} de ${money(amount ?? 0)} registrado` });
      setAmount(null);
      setReason('');
      await reload();
    } catch (e: any) {
      feedback(false);
      toast({ kind: 'error', text: e.message });
    }
  };
  return (
    <div className="card">
      <h3>Movimientos de caja</h3>
      <div className="seg">
        <button className={`btn ${type === 'egreso' ? 'active bad' : ''}`} onClick={() => setType('egreso')} data-testid="mov-egreso">
          Egreso (−)
        </button>
        <button className={`btn ${type === 'ingreso' ? 'active ok' : ''}`} onClick={() => setType('ingreso')} data-testid="mov-ingreso">
          Ingreso (+)
        </button>
      </div>
      <MoneyInput label="Monto" value={amount} onChange={setAmount} testId="mov-amount" />
      <label className="field">
        <span>Motivo</span>
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ej: pago de hielo, retiro parcial" data-testid="mov-reason" />
      </label>
      <button className="btn primary big" onClick={submit} data-testid="mov-submit">
        Registrar {type}
      </button>
      <ul className="list">
        {movements.map((mv) => (
          <li key={mv.id}>
            <span className={mv.type === 'egreso' ? 'bad' : 'ok'}>
              {mv.type === 'egreso' ? '−' : '+'}
              {money(mv.amount)}
            </span>
            <span>{mv.reason}</span>
            <small className="muted">
              {time(mv.at)} · {mv.by}
            </small>
          </li>
        ))}
      </ul>
    </div>
  );
}

function SalesPanel() {
  const { sales, user, users, settings, reload, toast, printSale, feedback, afterSale } = useApp();
  const [voiding, setVoiding] = useState<Sale | null>(null);
  const [reason, setReason] = useState('');
  const [needPin, setNeedPin] = useState(false);
  const [pinErr, setPinErr] = useState<string>();
  const list = sales.slice().reverse();

  const doVoid = async (by: string) => {
    try {
      await voidSale(voiding!.id, reason, by);
      feedback(true);
      toast({
        kind: 'ok',
        text: voiding!.method === 'cortesia' ? `Cortesía #${ticketLabel(voiding!)} anulada: el crédito vuelve a ${voiding!.courtesy?.name ?? 'la persona'} al sincronizar` : `Venta #${ticketLabel(voiding!)} anulada`,
      });
      setVoiding(null);
      setReason('');
      setNeedPin(false);
      await reload();
      afterSale(); // sincroniza ya (si era cortesía, devuelve el crédito)
    } catch (e: any) {
      feedback(false);
      toast({ kind: 'error', text: e.message });
    }
  };

  return (
    <div className="card">
      <h3>Ventas del turno ({sales.length})</h3>
      <div className="sales-list" data-testid="sales-list">
        {list.map((s) => (
          <div key={s.id} className={`sale-row ${s.voided ? 'voided' : ''}`} data-testid={`sale-${s.ticketNo}`}>
            <div>
              <b>#{ticketLabel(s)}</b> <small className="muted">{time(s.createdAt)}</small>
              <div className="small">{s.items.map((i) => `${i.qty}x ${i.name}${i.variantLabel ? ` (${i.variantLabel})` : ''}`).join(', ')}</div>
              {s.voided && <div className="small bad">ANULADA: {s.voided.reason} · {s.voided.by}</div>}
            </div>
            <div className="sale-right">
              <b>{money(s.total)}</b>
              <small className={`tag pay-${s.method}`}>{s.method === 'cortesia' ? `Cortesía · ${s.courtesy?.name ?? ''}` : methodLabel(s.method)}</small>
              {!s.printed && !s.voided && <small className="tag bad">sin imprimir</small>}
              <div className="row-actions">
                <button className="btn small" onClick={() => printSale(s, { reprint: true })}>
                  Reimprimir
                </button>
                {!s.voided && (
                  <button className="btn small danger" onClick={() => setVoiding(s)} data-testid={`void-${s.ticketNo}`}>
                    Anular
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}
        {!sales.length && <p className="muted">Todavía no hay ventas.</p>}
      </div>
      {voiding && (
        <Modal title={`Anular venta #${ticketLabel(voiding)} · ${money(voiding.total)}`} onClose={() => (setVoiding(null), setNeedPin(false))}>
          {!needPin ? (
            <>
              <p>{voiding.items.map((i) => `${i.qty}x ${i.name}`).join(', ')}</p>
              <label className="field">
                <span>Motivo (obligatorio)</span>
                <input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ej: cobrado con medio equivocado" data-testid="void-reason" />
              </label>
              <div className="quick-reasons">
                {['Error de carga', 'Medio de pago equivocado', 'Cliente se arrepintió', 'Producto agotado'].map((r) => (
                  <button key={r} className="btn small" onClick={() => setReason(r)}>
                    {r}
                  </button>
                ))}
              </div>
              <button
                className="btn danger huge"
                disabled={!reason.trim()}
                onClick={() => (settings.voidNeedsAdminPin && user?.role !== 'admin' ? setNeedPin(true) : doVoid(user!.name))}
                data-testid="void-confirm"
              >
                Confirmar anulación
              </button>
            </>
          ) : (
            <>
              <p>PIN de un administrador para autorizar:</p>
              <p className="muted small">{ORGANIZERS_NOTE}</p>
              <PinPad
                error={pinErr}
                onSubmit={(pin) => {
                  const admin = users.find((u) => u.role === 'admin' && u.pin === pin);
                  if (admin) doVoid(`${user!.name} (autorizó ${admin.name})`);
                  else setPinErr('PIN incorrecto ' + Date.now().toString().slice(-2));
                }}
              />
            </>
          )}
        </Modal>
      )}
    </div>
  );
}

function CloseShiftModal({ onClose, onClosed }: { onClose: () => void; onClosed: (s: Shift) => void }) {
  const { shift, sales, movements, user, settings, reload, toast, feedback, printReceipt } = useApp();
  const blind = settings.blindCount && user?.role !== 'admin';
  const sum = useMemo(() => summarize(shift!, sales, movements), [shift, sales, movements]);
  const [c, setC] = useState<{ efectivo: number | null; mp: number | null; tarjeta: number | null }>({ efectivo: null, mp: null, tarjeta: null });
  const [notes, setNotes] = useState('');
  const [confirm, setConfirm] = useState(false);
  const ready = c.efectivo !== null && c.mp !== null && c.tarjeta !== null;

  const submit = async () => {
    try {
      const closed = await closeShift(shift!.id, c as Counted, user!, notes);
      feedback(true);
      const z = zReceipt(closed, summarize(closed, sales, movements), movements, settings);
      await reload();
      onClosed(closed);
      printReceipt(z, { quiet: true });
      // backup automático al cerrar
      download(`tutrago-caja${closed.number}-ventas-${stamp()}.csv`, salesCsv(sales), 'text/csv;charset=utf-8');
    } catch (e: any) {
      feedback(false);
      toast({ kind: 'error', text: e.message });
    }
  };

  return (
    <Modal title={`Cierre de caja #${shift!.number}`} onClose={onClose} wide>
      {blind && <div className="banner">Arqueo ciego: contá la plata y cargá lo acreditado sin ver lo que espera el sistema.</div>}
      <div className="close-grid">
        {(['efectivo', 'mp', 'tarjeta'] as const).map((k) => (
          <div key={k} className={`close-row pay-${k}`}>
            <MoneyInput
              label={k === 'efectivo' ? 'Efectivo contado (incluye el fondo inicial)' : k === 'mp' ? 'Mercado Pago QR acreditado' : 'Posnet / Tarjeta (cierre de lote)'}
              value={c[k]}
              onChange={(v) => setC((x) => ({ ...x, [k]: v }))}
              testId={`count-${k}`}
            />
            {!blind && (
              <div className="close-exp">
                Sistema: <b>{money(sum.expected[k])}</b>
                {c[k] !== null && <span className={c[k] === sum.expected[k] ? 'ok' : 'bad'}> · dif {signedMoney(c[k]! - sum.expected[k])}</span>}
              </div>
            )}
          </div>
        ))}
      </div>
      <label className="field">
        <span>Observaciones</span>
        <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Opcional" />
      </label>
      {!confirm ? (
        <button className="btn danger huge" disabled={!ready} onClick={() => setConfirm(true)} data-testid="close-next">
          Cerrar caja
        </button>
      ) : (
        <div className="confirm-box">
          <p>¿Confirmás el cierre? Después no se pueden cargar ventas en este turno.</p>
          <button className="btn danger huge" onClick={submit} data-testid="close-confirm">
            Sí, cerrar e imprimir Ticket Z
          </button>
          <button className="btn ghost" onClick={() => setConfirm(false)}>
            Volver
          </button>
        </div>
      )}
    </Modal>
  );
}

function ShiftActions({ shift, sales, movements }: { shift: Shift; sales: Sale[]; movements: Movement[] }) {
  const { settings, printReceipt } = useApp();
  const sum = summarize(shift, sales, movements);
  const z = () => zReceipt(shift, sum, movements, settings);
  return (
    <div className="actions">
      <button className="btn primary big" onClick={() => printReceipt(z())} data-testid="print-z">
        <Printer className="ic" size={17} />
        Imprimir Ticket Z
      </button>
      <button className="btn big" onClick={() => printHtml(z(), settings)}>
        Vista imprimible
      </button>
      <button className="btn big" onClick={() => download(`tutrago-caja${shift.number}-ventas-${stamp()}.csv`, salesCsv(sales), 'text/csv;charset=utf-8')}>
        CSV ventas
      </button>
      <button className="btn big" onClick={() => download(`tutrago-caja${shift.number}-resumen-${stamp()}.csv`, summaryCsv(shift, sum, movements), 'text/csv;charset=utf-8')}>
        CSV resumen
      </button>
      <button
        className="btn big"
        onClick={() => download(`tutrago-caja${shift.number}-${stamp()}.json`, JSON.stringify({ shift, summary: sum, sales, movements }, null, 2), 'application/json')}
      >
        JSON
      </button>
    </div>
  );
}

function ClosedResult({ shift, onDone }: { shift: Shift; onDone: () => void }) {
  const [data, setData] = useState<{ sales: Sale[]; movements: Movement[] } | null>(null);
  const { settings } = useApp();
  useEffect(() => {
    loadShiftData(shift.id).then(setData);
  }, [shift.id]);
  if (!data) return null;
  return (
    <div className="page">
      <div className="page-head">
        <h1>
          Caja #{shift.number} cerrada <span className="muted">· {dateTime(shift.closedAt!)}</span>
        </h1>
        <button className="btn primary big" onClick={onDone} data-testid="closed-done">
          Listo
        </button>
      </div>
      <ShiftActions shift={shift} {...data} />
      <ShiftReport shift={shift} {...data} />
      <details className="card">
        <summary>Ver Ticket Z como texto</summary>
        <pre className="receipt-preview">{receiptToText(zReceipt(shift, summarize(shift, data.sales, data.movements), data.movements, settings))}</pre>
      </details>
    </div>
  );
}

function History() {
  const { user, setView } = useApp();
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [sel, setSel] = useState<Shift | null>(null);
  useEffect(() => {
    loadShifts().then(setShifts);
  }, []);
  if (sel) return <ClosedResult shift={sel} onDone={() => setSel(null)} />;
  const visible = user?.role === 'admin' ? shifts : shifts.slice(0, 1);
  return (
    <div className="page">
      <div className="page-head">
        <h1>Caja cerrada</h1>
        <button className="btn primary big" onClick={() => setView('pos')}>
          Abrir caja
        </button>
      </div>
      <div className="card">
        <h3>Turnos anteriores</h3>
        {!visible.length && <p className="muted">Todavía no hubo cierres.</p>}
        <ul className="list">
          {visible.map((s) => (
            <li key={s.id}>
              <b>Caja #{s.number}</b>
              <span>
                {s.operator} · {dateTime(s.openedAt)} → {s.closedAt ? dateTime(s.closedAt) : 'abierta'}
              </span>
              <button className="btn small" onClick={() => setSel(s)}>
                Ver / Ticket Z / Exportar
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
