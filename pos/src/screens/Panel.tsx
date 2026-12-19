import { useEffect, useMemo, useRef, useState } from 'react';
import { Stat } from '../components/ui';
import { HourBars } from '../components/HourBars';
import { api } from '../lib/cloud';
import { dateTime, money, time } from '../lib/format';
import { summarize } from '../lib/report';
import { BAR_GOAL, COURTESY_TOTAL, GLOBAL_GOAL, TICKEAN_NET, TICKEAN_TICKETS, WATER_ITEM, WATER_RED, WATER_YELLOW } from '../lib/voyant';
import { methodShort, PAY_METHODS, ticketLabel, type Movement, type Sale, type Shift } from '../lib/types';

interface CourtesyStats {
  enabled: boolean;
  globalMax: number | null;
  used: number;
  delivered: number;
  listValue: number;
}

const LS = 'tt-panel';

/**
 * Panel en vivo para el organizador (/panel): suma todas las cajas sincronizadas.
 * Sólo lectura. Pide la clave de caja.
 */
export function Panel() {
  const saved = useMemo(() => {
    try {
      const params = new URLSearchParams(location.search);
      const urlKey = params.get('key')?.trim();
      if (urlKey) {
        const next = { apiBase: '', apiKey: urlKey };
        localStorage.setItem(LS, JSON.stringify(next));
        params.delete('key');
        const qs = params.toString();
        history.replaceState(null, '', `${location.pathname}${qs ? `?${qs}` : ''}${location.hash}`);
        return next;
      }
      return JSON.parse(localStorage.getItem(LS) ?? '{}');
    } catch {
      return {};
    }
  }, []);
  const [cfg, setCfg] = useState<{ apiBase: string; apiKey: string }>({ apiBase: saved.apiBase ?? '', apiKey: saved.apiKey ?? '' });
  const [authed, setAuthed] = useState(!!saved.apiKey);
  const [data, setData] = useState<{ sales: Map<string, Sale>; movements: Map<string, Movement>; shifts: Map<string, Shift>; devices: any[] }>({
    sales: new Map(),
    movements: new Map(),
    shifts: new Map(),
    devices: [],
  });
  const [err, setErr] = useState<string>();
  const [updated, setUpdated] = useState<string>();
  const since = useRef<string | undefined>(undefined);
  const [onlyOpen, setOnlyOpen] = useState(false);
  const [courtesy, setCourtesy] = useState<CourtesyStats | null>(null);

  useEffect(() => {
    if (!authed) return;
    let stop = false;
    const tick = async () => {
      try {
        // pide de a páginas hasta ponerse al día
        for (let page = 0; page < 50; page++) {
          const r = await api<{ now: string; more?: boolean; sales: Sale[]; movements: Movement[]; shifts: Shift[]; devices: any[]; courtesy?: CourtesyStats }>(
            cfg,
            `data${since.current ? `?since=${encodeURIComponent(since.current)}` : ''}`
          );
          if (stop) return;
          since.current = r.now;
          if (r.courtesy) setCourtesy(r.courtesy);
          setData((d) => {
            const sales = new Map(d.sales);
            const movements = new Map(d.movements);
            const shifts = new Map(d.shifts);
            r.sales.forEach((s) => sales.set(s.id, s));
            r.movements.forEach((m) => movements.set(m.id, m));
            r.shifts.forEach((s) => shifts.set(s.id, s));
            return { sales, movements, shifts, devices: r.devices };
          });
          if (!r.more) break;
        }
        setErr(undefined);
        setUpdated(new Date().toISOString());
      } catch (e: any) {
        if (e.status === 401) {
          setAuthed(false);
          localStorage.removeItem(LS);
        }
        setErr(e.message);
      }
    };
    tick();
    const t = setInterval(tick, 10_000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [authed, cfg]);

  const view = useMemo(() => {
    const shifts = [...data.shifts.values()];
    const openIds = new Set(shifts.filter((s) => s.status === 'open').map((s) => s.id));
    const sales = [...data.sales.values()].filter((s) => !onlyOpen || openIds.has(s.shiftId)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const movements = [...data.movements.values()].filter((m) => !onlyOpen || openIds.has(m.shiftId));
    const relevant = shifts.filter((s) => !onlyOpen || s.status === 'open');
    const fake: Shift = { id: 'all', number: 0, openedAt: '', openedBy: '', operator: '', status: 'open', openingCash: relevant.reduce((a, s) => a + s.openingCash, 0) };
    return { sum: summarize(fake, sales, movements), sales, shifts };
  }, [data, onlyOpen]);

  if (!authed)
    return (
      <div className="center-screen">
        <div className="card narrow">
          <span className="logo big">TuTrago</span>
          <h1>Panel en vivo</h1>
          <label className="field">
            <span>Clave de panel (o de caja)</span>
            <input type="password" value={cfg.apiKey} onChange={(e) => setCfg({ ...cfg, apiKey: e.target.value })} data-testid="panel-key" autoFocus />
          </label>
          <details>
            <summary className="muted">Servidor</summary>
            <label className="field">
              <span>Servidor (vacío = este sitio)</span>
              <input value={cfg.apiBase} onChange={(e) => setCfg({ ...cfg, apiBase: e.target.value })} />
            </label>
          </details>
          {err && <div className="banner warn">{err}</div>}
          <button
            className="btn primary huge"
            data-testid="panel-enter"
            onClick={async () => {
              try {
                await api(cfg, `data?since=${encodeURIComponent(new Date().toISOString())}`); // valida la clave (sirve la de panel)
                localStorage.setItem(LS, JSON.stringify(cfg));
                setErr(undefined);
                setAuthed(true);
              } catch (e: any) {
                setErr(e.message);
              }
            }}
          >
            Entrar
          </button>
        </div>
      </div>
    );

  const { sum, sales, shifts } = view;
  const now = Date.now();
  const barPct = Math.min(100, (sum.totalSales / BAR_GOAL) * 100);
  const barLeft = Math.max(0, BAR_GOAL - sum.totalSales);
  const globalTotal = sum.totalSales + TICKEAN_NET;
  const waterTracked = data.devices.filter((d: any) => typeof d?.stock?.[WATER_ITEM] === 'number');
  const waterLeft = waterTracked.length ? waterTracked.reduce((a: number, d: any) => a + d.stock[WATER_ITEM], 0) : null;
  const waterState = waterLeft === null ? 'idle' : waterLeft < WATER_RED ? 'bad' : waterLeft < WATER_YELLOW ? 'warn' : 'ok';
  const cUsed = courtesy?.used ?? sum.courtesy.units;
  const cMax = courtesy?.globalMax ?? COURTESY_TOTAL;
  return (
    <div className="page panel" data-testid="panel">
      <div className="page-head">
        <h1>
          <span className="logo">TuTrago</span> Panel en vivo
        </h1>
        <div className="status">
          <label className="check small">
            <input type="checkbox" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} /> Sólo cajas abiertas
          </label>
          <span className={`pill ${err ? 'warn' : 'ok'}`}>{err ? `Sin conexión · ${err}` : updated ? `Actualizado ${time(updated)}` : 'Cargando…'}</span>
          <button className="pill btnpill" onClick={() => (localStorage.removeItem(LS), location.reload())}>
            Salir
          </button>
        </div>
      </div>
      <div className="card goal-card" data-testid="panel-goal">
        <div className="goal-row">
          <b>
            Meta barra: {money(sum.totalSales)} / {money(BAR_GOAL)} ({barPct.toFixed(1)}%)
          </b>
          <span className="muted">
            {barLeft > 0 ? `faltan ${money(barLeft)}` : '¡Meta alcanzada!'}
          </span>
        </div>
        <div className={`meter ${barPct >= 100 ? 'ok' : ''}`}>
          <span style={{ width: `${barPct}%` }} />
        </div>
        <div className="small muted">
          Global con Tickean: {money(globalTotal)} / {money(GLOBAL_GOAL)} · {TICKEAN_TICKETS} entradas online ({money(TICKEAN_NET)} netos)
        </div>
      </div>

      <div className="stats">
        <Stat label="Total vendido" value={money(sum.totalSales)} sub={`${sum.salesCount} ventas · promedio ${money(sum.avgTicket)}`} tone="accent" />
        {PAY_METHODS.map((m) => (
          <Stat key={m.id} label={m.label} value={money(sum.byMethod[m.id].amount)} sub={`${sum.byMethod[m.id].count} ventas`} tone={`pay-${m.id}`} />
        ))}
        <Stat label="Efectivo esperado en cajas" value={money(sum.expected.efectivo)} sub={`ingresos ${money(sum.ingresos)} · egresos ${money(sum.egresos)}`} />
        <Stat label="Anuladas" value={String(sum.voidedCount)} sub={money(sum.voidedAmount)} tone={sum.voidedCount ? 'warn' : ''} />
      </div>

      <div className="card" data-testid="panel-tarifa">
        <h3>Ventas por tarifa</h3>
        <div className="tarifa-grid">
          <Stat
            label="GENERAL (FREE)"
            value={money(sum.byTarifa.general.amount)}
            sub={`${sum.byTarifa.general.units} u. · ${sum.byTarifa.general.sales} ventas`}
          />
          <Stat
            label="CON VASO / STAFF"
            value={money(sum.byTarifa.vaso_voyant.amount)}
            sub={`${sum.byTarifa.vaso_voyant.units} u. · ${sum.byTarifa.vaso_voyant.sales} ventas · descontado ${money(sum.byTarifa.vaso_voyant.discount)}`}
            tone="warn"
          />
          <Stat
            label="Comandas mixtas"
            value={String(sum.byTarifa.mixtas)}
            sub="incluyen unidades en ambas tarifas"
          />
        </div>
      </div>

      <div className="two-col">
        <div className="card courtesy-card" data-testid="panel-courtesy">
          <div className="courtesy-row">
            <b>
              Cortesías usadas: {cUsed} / {cMax}
            </b>
            <span className="muted">
              {courtesy
                ? `valor carta ${money(courtesy.listValue)} · entregadas ${courtesy.delivered}${!courtesy.enabled ? ' · PAUSADAS' : ''}`
                : `valor carta ${money(sum.courtesy.listValue)} · no suman a la recaudación`}
            </span>
          </div>
          <div className={`meter ${cUsed >= cMax ? 'full' : ''}`}>
            <span style={{ width: `${Math.min(100, (cUsed / Math.max(1, cMax)) * 100)}%` }} />
          </div>
        </div>

        <div className={`card water-card ${waterState}`} data-testid="panel-water">
          <div className="goal-row">
            <b>
              {WATER_ITEM}: {waterLeft === null ? 'sin dato' : `${waterLeft} bot.`}
            </b>
            <span className={waterState === 'bad' ? 'bad' : waterState === 'warn' ? 'warn' : waterState === 'ok' ? 'ok' : 'muted'}>
              {waterState === 'idle'
                ? 'sin control de stock: cargá el stock inicial en la caja'
                : waterState === 'bad'
                  ? `ROJO (< ${WATER_RED}) · cortesías de agua BLOQUEADAS`
                  : waterState === 'warn'
                    ? `AMARILLO (< ${WATER_YELLOW}) · cerca del bloqueo de cortesías`
                    : `OK (≥ ${WATER_YELLOW})`}
            </span>
          </div>
          {waterLeft !== null && (
            <div className={`meter ${waterState}`}>
              <span style={{ width: `${Math.min(100, (Math.max(0, waterLeft) / 300) * 100)}%` }} />
            </div>
          )}
        </div>
      </div>
      <div className="card">
        <h3>Ventas por hora</h3>
        <HourBars data={sum.byHour} />
      </div>
      <div className="two-col">
        <div className="card">
          <h3>Cajas</h3>
          <table className="table cajas">
            <tbody>
              {data.devices.map((d: any) => {
                const ago = (now - new Date(d.last_seen).getTime()) / 60000;
                const open = shifts.find((s) => s.status === 'open' && (s.device ?? '') === (d.code ?? ''));
                const ds = sales.filter((s) => !s.voided && (s.device ?? '') === (d.code ?? ''));
                return (
                  <tr key={d.id}>
                    <td>
                      <b>{d.code ? `Caja ${d.code}` : 'Caja'}</b> <span className="muted">{d.name}</span>
                    </td>
                    <td>{open ? <span className="ok">abierta · {open.operator}</span> : <span className="muted">cerrada</span>}</td>
                    <td className={ago > 2 ? 'warn' : 'ok'}>{ago < 1 ? 'en línea' : `hace ${Math.round(ago)} min`}</td>
                    <td className="num">{money(ds.reduce((a, s) => a + s.total, 0))}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="card">
          <h3>Unidades (stock)</h3>
          <table className="table" data-testid="panel-units">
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
      <div className="two-col">
        <div className="card">
          <h3>Más vendidos</h3>
          <table className="table">
            <tbody>
              {sum.byProduct.slice(0, 10).map((p) => (
                <tr key={p.name + p.variantLabel}>
                  <td className="num big">{p.qty}</td>
                  <td>{p.name}</td>
                  <td className="num">{money(p.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="card">
          <h3>Últimas ventas</h3>
          <table className="table">
            <tbody>
              {sales
                .slice(-12)
                .reverse()
                .map((s) => (
                  <tr key={s.id} className={s.voided ? 'muted' : ''}>
                    <td>#{ticketLabel(s)}</td>
                    <td>{time(s.createdAt)}</td>
                    <td>{methodShort(s.method)}</td>
                    <td className="num">{s.voided ? 'ANULADA' : money(s.total)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
          {sales.length > 0 && <p className="muted small">Primera venta {dateTime(sales[0].createdAt)}</p>}
        </div>
      </div>
    </div>
  );
}
