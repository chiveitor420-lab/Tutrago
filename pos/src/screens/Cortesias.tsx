import { Copy, Gift, Minus, Pause, Play, Plus, Send, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Stat } from '../components/ui';
import { api } from '../lib/cloud';
import { money, time } from '../lib/format';
import { loadAllSales } from '../lib/store';
import { CATEGORIES, type Sale } from '../lib/types';
import { COURTESY_TOTAL, ORGANIZERS_NOTE, parseBulk, VOYANT_VOUCHERS } from '../lib/voyant';
import { useApp } from '../state';

interface Voucher {
  id: string;
  name: string;
  code: string;
  quota: number;
  used: number;
  active: boolean;
  allowedCategories: string[];
  allowedProductIds: string[];
  allowPromos: boolean;
  note?: string;
  listValue: number;
}
interface Data {
  config: { enabled: boolean; globalMax: number | null };
  stats: { used: number; delivered: number; listValue: number };
  vouchers: Voucher[];
}
interface LogRow {
  id: string;
  name: string;
  code?: string;
  source: 'pedir' | 'pos-codigo' | 'pos-admin';
  units: number;
  listValue: number;
  items: { name: string; qty: number; variantLabel?: string }[];
  status: 'reserved' | 'delivered' | 'refunded';
  orderCode?: string;
  createdAt: string;
}

const STATUS: Record<LogRow['status'], string> = { reserved: 'Pedido (en barra)', delivered: 'Entregado', refunded: 'Devuelto' };
const SOURCE: Record<LogRow['source'], string> = { pedir: 'Celular', 'pos-codigo': 'Barra con código', 'pos-admin': 'Barra con PIN admin' };
const SINGLE_CATS = CATEGORIES.filter((c) => c.id !== 'promos');

export { parseBulk };

/**
 * Consumiciones / cortesías digitales del evento (sólo admin, necesita la nube).
 * Tope global, códigos por persona con cupo, link de WhatsApp y registro en vivo.
 */
export function Cortesias() {
  const { settings, products, toast, setView } = useApp();
  const cloudOn = settings.cloudEnabled && !!settings.apiKey;
  const [data, setData] = useState<Data | null>(null);
  const [log, setLog] = useState<LogRow[]>([]);
  const [err, setErr] = useState<string>();
  const [capTxt, setCapTxt] = useState('');
  const [q, setQ] = useState('');
  // alta
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [quota, setQuota] = useState(2);
  const [cats, setCats] = useState<string[]>([]);
  const [prods, setProds] = useState<string[]>([]);
  const [promos, setPromos] = useState(false);
  const [bulk, setBulk] = useState('');
  const [applyingNomina, setApplyingNomina] = useState(false);
  const [localSales, setLocalSales] = useState<Sale[]>([]);

  useEffect(() => {
    loadAllSales().then(setLocalSales).catch(() => {});
  }, [cloudOn]);

  const load = useCallback(async () => {
    try {
      const [d, l] = await Promise.all([api<Data>(settings, 'vouchers'), api<{ log: LogRow[] }>(settings, 'vouchers/log')]);
      setData(d);
      setLog(l.log);
      setErr(undefined);
    } catch (e: any) {
      setErr(e.message);
    }
  }, [settings]);

  useEffect(() => {
    if (!cloudOn) return;
    load();
    const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, [cloudOn, load]);

  useEffect(() => {
    if (data) setCapTxt(data.config.globalMax === null ? '' : String(data.config.globalMax));
    // sólo al cargar la config, no en cada refresco mientras se escribe
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.config.globalMax]);

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    try {
      await fn();
      if (ok) toast({ kind: 'ok', text: ok });
      await load();
      return true;
    } catch (e: any) {
      toast({ kind: 'error', text: e.message });
      return false;
    }
  };

  const origin = (settings.apiBase || location.origin).replace(/\/$/, '');
  const link = (v: Voucher) => `${origin}/pedir?c=${encodeURIComponent(v.code)}`;
  const message = (v: Voucher) =>
    `Hola ${v.name}! Tenés ${v.quota === 1 ? '1 consumición' : `${v.quota} consumiciones`} en ${settings.eventName}. ` +
    `Pedí desde acá y retirá en la barra con el código que te aparece (no hace falta pagar): ${link(v)}`;
  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast({ kind: 'ok', text: `${what} copiado` });
    } catch {
      prompt('Copiá el texto:', text);
    }
  };

  const allowed = { allowedCategories: cats, allowedProductIds: prods, allowPromos: promos };
  const singles = useMemo(() => products.filter((p) => p.category !== 'promos'), [products]);
  const bulkRows = useMemo(() => parseBulk(bulk), [bulk]);
  const allowedText = (v: Voucher) => {
    const parts = [
      ...v.allowedCategories.map((c) => CATEGORIES.find((x) => x.id === c)?.label ?? c),
      ...v.allowedProductIds.map((id) => products.find((p) => p.id === id)?.name ?? id),
    ];
    return (parts.length ? parts.join(', ') : 'Toda la carta individual') + (v.allowPromos ? ' + promos' : '');
  };

  const applyVoyantVouchers = async () => {
    if (applyingNomina) return;
    setApplyingNomina(true);
    try {
      const current = await api<Data>(settings, 'vouchers');
      const byCode = new Map(current.vouchers.map((v) => [v.code.toUpperCase(), v]));
      const officialCodes = new Set(VOYANT_VOUCHERS.map((d) => d.code.toUpperCase()));
      const extras = current.vouchers.filter((v) => !officialCodes.has(v.code.toUpperCase()));
      const errors: string[] = [];

      if (extras.length) {
        const list = extras.map((v) => `${v.code} (${v.name}, usado ${v.used}/${v.quota})`).join('\n');
        if (confirm(`Hay ${extras.length} código(s) fuera de la nómina oficial:\n${list}\n\n¿Borrar los que no se usaron y pausar los que sí?`)) {
          for (const v of extras) {
            try {
              if (v.used === 0) await api(settings, 'vouchers/delete', { method: 'POST', json: { id: v.id } });
              else await api(settings, 'vouchers/update', { method: 'POST', json: { id: v.id, active: false, note: 'FUERA DE NÓMINA' } });
            } catch (e: any) {
              errors.push(`${v.code}: ${e.message}`);
            }
          }
        }
      }

      const missing = [];
      for (const def of VOYANT_VOUCHERS) {
        const ex = byCode.get(def.code.toUpperCase());
        if (ex) {
          try {
            // NO tocamos `active` para no volver a pausar VIPs ya habilitados por el admin
            await api(settings, 'vouchers/update', {
              method: 'POST',
              json: {
                id: ex.id,
                name: def.name,
                quota: def.quota,
                allowedCategories: def.allowedCategories,
                allowedProductIds: def.allowedProductIds,
                allowPromos: false,
                note: def.note,
              },
            });
          } catch (e: any) {
            errors.push(`${def.code}: ${e.message}`);
          }
        } else {
          missing.push({
            name: def.name,
            quota: def.quota,
            code: def.code,
            allowedCategories: def.allowedCategories,
            allowedProductIds: def.allowedProductIds,
            allowPromos: false,
            note: def.note,
            active: def.active,
          });
        }
      }

      if (missing.length) {
        await api(settings, 'vouchers', { method: 'POST', json: { items: missing } });
      }
      await api(settings, 'vouchers/config', { method: 'PUT', json: { enabled: true, globalMax: COURTESY_TOTAL } });
      const after = await api<Data>(settings, 'vouchers');
      setData(after);
      const matched = after.vouchers.filter((v) => officialCodes.has(v.code.toUpperCase()));
      const sumQuota = matched.reduce((a, v) => a + v.quota, 0);
      await load();
      if (errors.length) {
        toast({ kind: 'error', sticky: true, text: `Nómina con avisos (${matched.length} cód. / ${sumQuota} u.): ${errors.join(' · ')}` });
      } else if (matched.length === VOYANT_VOUCHERS.length && sumQuota === COURTESY_TOTAL) {
        toast({ kind: 'ok', text: `Nómina cargada: ${matched.length} códigos · ${sumQuota} consumiciones (12 VIP en RESERVA)` });
      } else {
        toast({ kind: 'error', text: `Verificar nómina: quedaron ${matched.length} códigos y suma ${sumQuota} (esperado 37 / ${COURTESY_TOTAL})` });
      }
    } catch (e: any) {
      toast({ kind: 'error', text: e.message });
    } finally {
      setApplyingNomina(false);
    }
  };

  const localSummary = useMemo(() => {
    const byCode = new Map<string, number>();
    const byName = new Map<string, number>();
    let totalUnits = 0;
    let totalListValue = 0;
    for (const s of localSales) {
      if (s.voided || s.method !== 'cortesia') continue;
      const units = s.items.reduce((a, i) => a + i.qty, 0);
      const lv = s.items.reduce((a, i) => a + (i.listPrice ?? i.unitPrice) * i.qty, 0);
      totalUnits += units;
      totalListValue += lv;
      const c = s.courtesy?.code?.toUpperCase();
      const n = s.courtesy?.name?.trim().toLowerCase();
      if (c) byCode.set(c, (byCode.get(c) ?? 0) + units);
      else if (n) byName.set(n, (byName.get(n) ?? 0) + units);
    }
    const rows = VOYANT_VOUCHERS.map((d) => {
      const used = (byCode.get(d.code.toUpperCase()) ?? 0) + (byName.get(d.name.trim().toLowerCase()) ?? 0);
      return { ...d, used };
    });
    return { rows, totalUnits, totalListValue };
  }, [localSales]);

  if (!cloudOn) {
    const filteredLocal = localSummary.rows.filter((v) => !q || `${v.name} ${v.code}`.toLowerCase().includes(q.toLowerCase()));
    return (
      <div className="page" data-testid="cortesias">
        <div className="page-head">
          <h1>
            Cortesías <span className="muted">· nómina local (sin nube)</span>
          </h1>
          <button className="btn primary" onClick={() => setView('ajustes')}>
            Conectar Nube
          </button>
        </div>
        <div className="banner warn">
          Las consumiciones digitales se sincronizan con la nube. Activá "Sincronizar con la nube" en Ajustes para compartir el conteo entre cajas y habilitar pedidos desde el celular. Abajo ves el conteo local de esta caja sobre la nómina oficial.
        </div>

        <div className="card courtesy-card">
          <h3>Resumen local · 37 códigos · {COURTESY_TOTAL} consumiciones</h3>
          <div className="stats">
            <Stat label="Usadas (esta caja)" value={`${localSummary.totalUnits} / ${COURTESY_TOTAL}`} sub="actualiza con cortesías locales" tone="courtesy" />
            <Stat label="Valor a precio de carta" value={money(localSummary.totalListValue)} sub="no suma a la recaudación" />
            <Stat label="Restantes" value={String(Math.max(0, COURTESY_TOTAL - localSummary.totalUnits))} sub="25 activos · 12 VIP en reserva" />
          </div>
          <div className={`meter ${localSummary.totalUnits >= COURTESY_TOTAL ? 'full' : ''}`}>
            <span style={{ width: `${Math.min(100, (localSummary.totalUnits / COURTESY_TOTAL) * 100)}%` }} />
          </div>
          <ul className="voyant-rules">
            <li>Todas las <b>Promos 2x</b> quedan excluidas del canje (1 consumición = 1 bebida individual).</li>
            <li><b>BAR1, BAR2, CAJA1, PUERTA</b> (12 cupos): sólo <b>Coca-Cola Vaso 500cc</b> (sin alcohol ni Agua Mineral).</li>
            <li><b>VIP01 a VIP12</b> (24 cupos): en <b>RESERVA</b> y sin Agua Mineral.</li>
            <li>{ORGANIZERS_NOTE}</li>
          </ul>
        </div>

        <div className="card">
          <div className="page-head">
            <h3>Personas y códigos ({VOYANT_VOUCHERS.length})</h3>
            <input className="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar" />
          </div>
          <table className="table vouchers-table" data-testid="vouchers-table-local">
            <tbody>
              {filteredLocal.map((v) => (
                <tr key={v.code} className={v.active ? '' : 'paused'} data-testid={`voucher-local-${v.code}`}>
                  <td>
                    <b>{v.name}</b>
                    {v.note && (
                      <span className={`tag ${!v.active && v.note.startsWith('RESERVA') ? 'reserve-tag' : ''}`}>
                        {!v.active && v.note.startsWith('RESERVA') ? 'RESERVA' : v.note}
                      </span>
                    )}
                    <div className="small muted">
                      {allowedText({
                        id: v.code,
                        name: v.name,
                        code: v.code,
                        quota: v.quota,
                        used: v.used,
                        active: v.active,
                        allowedCategories: v.allowedCategories,
                        allowedProductIds: v.allowedProductIds,
                        allowPromos: false,
                        listValue: 0,
                      })}
                    </div>
                  </td>
                  <td className="code">{v.code}</td>
                  <td className="num big">
                    {v.used}/{v.quota}
                  </td>
                  <td className="small muted num">quedan {Math.max(0, v.quota - v.used)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  const vouchers = (data?.vouchers ?? []).filter((v) => !q || `${v.name} ${v.code}`.toLowerCase().includes(q.toLowerCase()));
  const cap = data?.config.globalMax ?? null;
  const used = data?.stats.used ?? 0;
  const assigned = (data?.vouchers ?? []).reduce((a, v) => a + v.quota, 0);

  return (
    <div className="page" data-testid="cortesias">
      <div className="page-head">
        <h1>
          Cortesías <span className="muted">· consumiciones digitales</span>
        </h1>
      </div>
      {err && <div className="banner warn">{err}</div>}
      {!settings.qrOrdersEnabled && (
        <div className="banner warn">
          Para que la barra vea los pedidos de cortesía activá "Recibir pedidos desde el celular" en Ajustes → Nube.
        </div>
      )}

      <div className="card courtesy-card">
        <h3>Nómina oficial Voyant · 37 códigos · {COURTESY_TOTAL} consumiciones</h3>
        <ul className="voyant-rules">
          <li>Todas las <b>Promos 2x</b> quedan excluidas del canje por código (1 consumición = 1 bebida individual).</li>
          <li><b>BAR1, BAR2, CAJA1, PUERTA</b> (12 cupos): sólo <b>Coca-Cola Vaso 500cc</b> (sin alcohol ni Agua Mineral).</li>
          <li><b>VIP01 a VIP12</b> (24 cupos): en <b>RESERVA</b> y sin Agua Mineral (tocar "Activar" si se superan 200 asistentes).</li>
          <li><b>Agua Mineral 500ml</b>: se bloquea automáticamente en cortesías si el stock baja de <b>200</b> botellas (sólo venta paga).</li>
          <li>{ORGANIZERS_NOTE}</li>
        </ul>
        <div className="actions">
          <button
            className="btn primary big"
            disabled={applyingNomina}
            onClick={applyVoyantVouchers}
            data-testid="apply-voyant-vouchers"
          >
            {applyingNomina ? 'Cargando nómina…' : 'Cargar nómina Voyant (37 códigos · 160)'}
          </button>
        </div>
      </div>

      <div className="card courtesy-card">
        <h3>Límite total de cortesías de la noche</h3>
        <div className="stats">
          <Stat label="Usadas" value={`${used} / ${cap ?? 'sin tope'}`} sub={`entregadas ${data?.stats.delivered ?? 0}`} tone="courtesy" />
          <Stat label="Valor a precio de carta" value={money(data?.stats.listValue ?? 0)} sub="no suma a la recaudación" />
          <Stat label="Asignadas a personas" value={String(assigned)} sub={`${data?.vouchers.length ?? 0} códigos`} />
        </div>
        {cap !== null && (
          <div className={`meter ${used >= cap ? 'full' : ''}`} data-testid="courtesy-meter">
            <span style={{ width: `${Math.min(100, (used / Math.max(1, cap)) * 100)}%` }} />
          </div>
        )}
        <div className="form-grid">
          <label className="field">
            <span>Tope global (vacío = sin tope)</span>
            <input inputMode="numeric" value={capTxt} onChange={(e) => setCapTxt(e.target.value.replace(/\D/g, ''))} placeholder="Ej: 50" data-testid="courtesy-cap" />
          </label>
        </div>
        <div className="actions">
          <button
            className="btn primary"
            onClick={() => run(() => api(settings, 'vouchers/config', { method: 'PUT', json: { globalMax: capTxt === '' ? null : Number(capTxt) } }), 'Tope guardado')}
            data-testid="courtesy-cap-save"
          >
            Guardar tope
          </button>
          <label className="check">
            <input
              type="checkbox"
              checked={!!data?.config.enabled}
              onChange={(e) => run(() => api(settings, 'vouchers/config', { method: 'PUT', json: { enabled: e.target.checked } }), e.target.checked ? 'Cortesías activadas' : 'Cortesías pausadas')}
              data-testid="courtesy-enabled"
            />
            Cortesías activadas {data && !data.config.enabled && <b className="warn">· PAUSADAS</b>}
          </label>
        </div>
      </div>

      <div className="two-col">
        <div className="card">
          <h3>Nueva persona</h3>
          <div className="form-grid">
            <label className="field">
              <span>Nombre visible</span>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ej: Mateo - DJ 02hs" data-testid="voucher-name" />
            </label>
            <label className="field">
              <span>Código (vacío = automático)</span>
              <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="Ej: MATEO-7K" data-testid="voucher-code" />
            </label>
            <label className="field">
              <span>Cantidad</span>
              <input inputMode="numeric" value={quota} onChange={(e) => setQuota(Math.min(1000, Number(e.target.value.replace(/\D/g, '')) || 0))} data-testid="voucher-quota" />
            </label>
          </div>
          <p className="small muted">Qué puede pedir (nada marcado = toda la carta individual · 1 consumición = 1 bebida):</p>
          <div className="chips">
            {SINGLE_CATS.map((c) => (
              <button key={c.id} className={`chip ${cats.includes(c.id) ? 'on' : ''}`} onClick={() => setCats((x) => (x.includes(c.id) ? x.filter((y) => y !== c.id) : [...x, c.id]))}>
                {c.label}
              </button>
            ))}
          </div>
          <details>
            <summary className="muted small">Productos puntuales</summary>
            <div className="chips">
              {singles.map((p) => (
                <button key={p.id} className={`chip ${prods.includes(p.id) ? 'on' : ''}`} onClick={() => setProds((x) => (x.includes(p.id) ? x.filter((y) => y !== p.id) : [...x, p.id]))}>
                  {p.name}
                </button>
              ))}
            </div>
          </details>
          <label className="check small">
            <input type="checkbox" checked={promos} onChange={(e) => setPromos(e.target.checked)} /> Permitir promos (una promo cuenta como 1 consumición)
          </label>
          <button
            className="btn primary big"
            disabled={!name.trim()}
            onClick={async () => {
              const ok = await run(() => api(settings, 'vouchers', { method: 'POST', json: { items: [{ name, code: code || undefined, quota, ...allowed }] } }), `${name} cargado`);
              if (ok) (setName(''), setCode(''));
            }}
            data-testid="voucher-create"
          >
            <Plus className="ic" size={16} /> Crear código
          </button>
        </div>

        <div className="card bulk">
          <h3>Carga rápida</h3>
          <p className="small muted">
            Un renglón por persona: <code>Nombre, Cantidad</code> (opcional <code>, CODIGO</code>). Usa lo marcado en "Qué puede pedir".
          </p>
          <label className="field">
            <span>Lista</span>
            <textarea value={bulk} onChange={(e) => setBulk(e.target.value)} placeholder={'Mateo - DJ 02hs, 3\nFranco - Caja, 2\nSonido, 2'} data-testid="voucher-bulk" />
          </label>
          <button
            className="btn primary big"
            disabled={!bulkRows.length}
            onClick={async () => {
              const ok = await run(
                () => api(settings, 'vouchers', { method: 'POST', json: { items: bulkRows.map((r) => ({ ...r, ...allowed })) } }),
                `${bulkRows.length} personas cargadas`
              );
              if (ok) setBulk('');
            }}
            data-testid="voucher-bulk-create"
          >
            Cargar {bulkRows.length || ''} {bulkRows.length === 1 ? 'persona' : 'personas'}
          </button>
        </div>
      </div>

      <div className="card">
        <div className="page-head">
          <h3>Personas y códigos ({data?.vouchers.length ?? 0})</h3>
          <input className="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar" />
        </div>
        <table className="table vouchers-table" data-testid="vouchers-table">
          <tbody>
            {vouchers.map((v) => (
              <tr key={v.id} className={v.active ? '' : 'paused'} data-testid={`voucher-${v.code}`}>
                <td>
                  <b>{v.name}</b>
                  {v.note && (
                    <span className={`tag ${!v.active && v.note.startsWith('RESERVA') ? 'reserve-tag' : ''}`}>
                      {!v.active && v.note.startsWith('RESERVA') ? 'RESERVA' : v.note}
                    </span>
                  )}
                  <div className="small muted">
                    {allowedText(v)}
                    {v.note && !v.active && v.note.startsWith('RESERVA') ? ` · ${v.note}` : ''}
                  </div>
                </td>
                <td className="code">{v.code}</td>
                <td className="num big" data-testid={`voucher-usage-${v.code}`}>
                  {v.used}/{v.quota}
                </td>
                <td className="row-actions">
                  <button className="btn small" aria-label="Restar 1" onClick={() => run(() => api(settings, 'vouchers/update', { method: 'POST', json: { id: v.id, quotaDelta: -1 } }))} disabled={v.quota <= v.used} data-testid={`voucher-minus-${v.code}`}>
                    <Minus className="ic" size={14} />
                  </button>
                  <button className="btn small" aria-label="Sumar 1" onClick={() => run(() => api(settings, 'vouchers/update', { method: 'POST', json: { id: v.id, quotaDelta: 1 } }))} data-testid={`voucher-plus-${v.code}`}>
                    <Plus className="ic" size={14} />
                  </button>
                  <button
                    className={`btn small ${v.active ? '' : 'ok'}`}
                    onClick={() => run(() => api(settings, 'vouchers/update', { method: 'POST', json: { id: v.id, active: !v.active } }), `${v.name}: ${v.active ? 'pausado' : 'activo'}`)}
                    data-testid={`voucher-toggle-${v.code}`}
                  >
                    {v.active ? <Pause className="ic" size={14} /> : <Play className="ic" size={14} />}
                    {v.active ? 'Pausar' : 'Activar'}
                  </button>
                  <button className="btn small" onClick={() => copy(message(v), 'Mensaje con link')} data-testid={`voucher-copy-${v.code}`}>
                    <Copy className="ic" size={14} /> Copiar link WhatsApp
                  </button>
                  <a className="btn small" href={`https://wa.me/?text=${encodeURIComponent(message(v))}`} target="_blank" rel="noreferrer">
                    <Send className="ic" size={14} /> WhatsApp
                  </a>
                  {v.used === 0 && (
                    <button
                      className="btn small danger"
                      aria-label="Borrar"
                      onClick={() => confirm(`¿Borrar el código de ${v.name}?`) && run(() => api(settings, 'vouchers/delete', { method: 'POST', json: { id: v.id } }), 'Borrado')}
                    >
                      <Trash2 className="ic" size={14} />
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {!vouchers.length && (
              <tr>
                <td className="muted">{data ? 'Todavía no hay códigos.' : 'Cargando…'}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="card">
        <h3>
          <Gift className="ic" size={16} /> Registro en vivo
        </h3>
        <table className="table" data-testid="vouchers-log">
          <tbody>
            {log.map((r) => (
              <tr key={r.id} className={r.status === 'refunded' ? 'muted' : ''}>
                <td>{time(r.createdAt)}</td>
                <td>
                  <b>{r.name}</b> {r.code && <small className="muted">{r.code}</small>}
                </td>
                <td>{r.items.map((i) => `${i.qty}x ${i.name}${i.variantLabel ? ` (${i.variantLabel})` : ''}`).join(', ')}</td>
                <td className="small muted">
                  {SOURCE[r.source] ?? r.source}
                  {r.orderCode ? ` · ${r.orderCode}` : ''}
                </td>
                <td className={r.status === 'delivered' ? 'ok' : r.status === 'refunded' ? 'muted' : 'warn'}>{STATUS[r.status] ?? r.status}</td>
                <td className="num muted">{money(r.listValue)}</td>
              </tr>
            ))}
            {!log.length && (
              <tr>
                <td className="muted">Todavía no se pidió ninguna cortesía.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
