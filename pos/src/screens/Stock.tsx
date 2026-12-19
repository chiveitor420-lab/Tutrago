import { X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { applyVoyantStock, removeStock, setStock, stockItems } from '../lib/store';
import { useApp } from '../state';

/**
 * Stock físico por unidad. Se carga lo que hay (conteo) y el sistema descuenta lo vendido
 * desde ese momento, con las promos desglosadas. "Recontar" pisa el conteo.
 */
export function Stock() {
  const { products, stock, remaining, user, reload, toast } = useApp();
  const isAdmin = user?.role === 'admin';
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
              if (!confirm('Hacelo en UNA sola caja (la principal): el panel suma el stock de todas. ¿Cargar el stock inicial oficial de Voyant?')) return;
              await applyVoyantStock();
              await reload();
              toast({ kind: 'ok', text: 'Stock inicial Voyant cargado (Agua 300, Gin Tonic 270, Gin Soda 360…)' });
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
    </div>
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
