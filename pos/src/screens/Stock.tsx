import { X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { applyVoyantStock, loadDepotStock, removeStock, saveDepotItem, setStock, stockItems } from '../lib/store';
import type { DepotItem } from '../lib/voyant';
import { useApp } from '../state';

/**
 * Stock físico por unidad. Se carga lo que hay (conteo) y el sistema descuenta lo vendido
 * desde ese momento, con las promos desglosadas. "Recontar" pisa el conteo.
 */
export function Stock() {
  const { products, stock, remaining, user, reload, toast } = useApp();
  const isAdmin = user?.role === 'admin';
  const [depot, setDepot] = useState<DepotItem[]>([]);

  useEffect(() => {
    loadDepotStock().then(setDepot).catch(() => {});
  }, []);

  const items = useMemo(() => {
    const set = new Set([...stockItems(products), ...Object.keys(stock)]);
    return [...set].sort((a, b) => {
      const ta = stock[a] ? 0 : 1;
      const tb = stock[b] ? 0 : 1;
      return ta - tb || a.localeCompare(b);
    });
  }, [products, stock]);

  return (
    <div className="page">
      <div className="page-head">
        <h1>Stock</h1>
        {isAdmin && (
          <button
            className="btn primary"
            data-testid="apply-voyant-stock"
            onClick={async () => {
              if (!confirm('Hacelo en UNA sola caja (la principal): el panel suma el stock de todas. ¿Cargar el stock inicial oficial de Voyant (sin Gin)?')) return;
              await applyVoyantStock();
              setDepot(await loadDepotStock());
              await reload();
              toast({ kind: 'ok', text: 'Stock inicial Voyant cargado (sin Gin): Fernet 1.020, Coca 379, Agua 300, Carpano 180…' });
            }}
          >
            Cargar stock inicial Voyant
          </button>
        )}
      </div>
      <div className="banner">
        Cargá cuántas unidades hay (latas, vasos, botellas) y el sistema descuenta cada venta, incluidas las promos. Cuando queda poco, el botón de la
        bebida avisa "quedan N". Si contás de nuevo, tocá Guardar con el número real.
      </div>
      <div className="card">
        <table className="table stock">
          <thead>
            <tr>
              <th>Unidad</th>
              <th>Quedan</th>
              <th>Conteo</th>
              <th>Avisar con</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {items.map((it) => (
              <StockRow
                key={it + (stock[it]?.setAt ?? '')}
                item={it}
                tracked={!!stock[it]}
                left={remaining[it]}
                count={stock[it]?.count}
                alert={stock[it]?.alert ?? 10}
                onSave={async (count, alert) => {
                  await setStock(it, count, alert);
                  await reload();
                  toast({ kind: 'ok', text: `${it}: ${count} unidades cargadas` });
                }}
                onRemove={async () => {
                  await removeStock(it);
                  await reload();
                }}
              />
            ))}
          </tbody>
        </table>
      </div>

      <div className="card" data-testid="depot-inventory">
        <h3>Inventario físico de bultos e insumos (Apertura 19D)</h3>
        <p className="small muted">Referencia consolidada de compra real y depósito (Gin dado de baja). Los cambios se guardan en esta caja.</p>
        <table className="table stock">
          <thead>
            <tr>
              <th>Insumo</th>
              <th className="num">Cantidad</th>
              <th>Unidad</th>
              <th>Notas</th>
              {isAdmin && <th></th>}
            </tr>
          </thead>
          <tbody>
            {depot.map((d) => (
              <DepotRow
                key={d.id + '-' + d.qty}
                item={d}
                isAdmin={isAdmin}
                onSave={async (qty) => {
                  const next = await saveDepotItem(d.id, qty);
                  setDepot(next);
                  toast({ kind: 'ok', text: `${d.name}: ${qty} ${d.unit}` });
                }}
              />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function DepotRow({ item, isAdmin, onSave }: { item: DepotItem; isAdmin: boolean; onSave: (qty: number) => void }) {
  const [val, setVal] = useState(String(item.qty));
  const tone = item.qty === 0 ? 'bad' : item.id === 'agua_500' && item.qty < 220 ? 'warn' : '';
  return (
    <tr className={item.qty === 0 ? 'out' : ''} data-testid={`depot-${item.id}`}>
      <td>
        <b>{item.name}</b>
        <div className="small muted">{item.presentation}</div>
      </td>
      <td className={`num big ${tone}`} data-label="Cantidad">
        {isAdmin ? (
          <input className="mini" inputMode="numeric" value={val} onChange={(e) => setVal(e.target.value.replace(/\D/g, ''))} />
        ) : (
          item.qty
        )}
      </td>
      <td className="muted" data-label="Unidad">
        {item.unit}
      </td>
      <td className="small muted" data-label="Notas">
        {item.note}
      </td>
      {isAdmin && (
        <td className="actions-cell">
          <button className="btn small primary" disabled={val === '' || Number(val) === item.qty} onClick={() => onSave(Number(val))}>
            Guardar
          </button>
        </td>
      )}
    </tr>
  );
}

function StockRow(props: {
  item: string;
  tracked: boolean;
  left?: number;
  count?: number;
  alert: number;
  onSave: (count: number, alert: number) => void;
  onRemove: () => void;
}) {
  const [count, setCount] = useState(props.left !== undefined ? String(Math.max(0, props.left)) : '');
  const [alert, setAlert] = useState(String(props.alert));
  const left = props.left;
  const tone = left === undefined ? '' : left <= 0 ? 'bad' : left <= props.alert ? 'warn' : 'ok';
  const id = props.item.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  return (
    <tr data-testid={`stockrow-${id}`}>
      <td>
        <b>{props.item}</b>
      </td>
      <td className={`num big ${tone}`} data-label="Quedan" data-testid={`left-${id}`}>
        {left === undefined ? <span className="muted">—</span> : left}
      </td>
      <td data-label="Conteo">
        <input className="mini" inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value.replace(/\D/g, ''))} placeholder="0" data-testid={`count-${id}`} />
      </td>
      <td data-label="Avisar con">
        <input className="mini" inputMode="numeric" value={alert} onChange={(e) => setAlert(e.target.value.replace(/\D/g, ''))} />
      </td>
      <td className="actions-cell">
        <button className="btn small primary" disabled={count === ''} onClick={() => props.onSave(Number(count), Number(alert || 0))} data-testid={`save-${id}`}>
          {props.tracked ? 'Recontar' : 'Guardar'}
        </button>
        {props.tracked && (
          <button className="btn small ghost" onClick={props.onRemove} title="Dejar de controlar" aria-label="Dejar de controlar">
            <X className="ic" size={16} />
          </button>
        )}
      </td>
    </tr>
  );
}
