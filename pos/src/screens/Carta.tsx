import { ArrowDown, ArrowUp } from 'lucide-react';
import { useState } from 'react';
import { Modal, MoneyInput } from '../components/ui';
import { money } from '../lib/format';
import { applyVoyantCatalog, saveProduct } from '../lib/store';
import { uid } from '../lib/db';
import { formatHours } from '../lib/voyant';
import { CATEGORIES, type Category, type Product, type Variant } from '../lib/types';
import { useApp } from '../state';

/** "1 Fernet + 1 Vodka Pomelo" <-> componentes. Una línea por variante. */
export function variantsToText(p: Product): string {
  return p.variants.map((v) => v.components.map((c) => `${c.qty} ${c.item}`).join(' + ')).join('\n');
}

export function textToVariants(text: string, product: Product, previous: Variant[]): Variant[] {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.map((line) => {
    const components = line
      .split('+')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const m = part.match(/^(\d+)\s*x?\s+(.+)$/i);
        return m ? { qty: parseInt(m[1], 10), item: m[2].trim() } : { qty: 1, item: part };
      });
    const auto = components.map((c) => `${c.qty} ${c.item.replace(/^(Cerveza|Vodka Skyy \+) /, '').replace(/ Branca con Coca$/, '')}`).join(' + ');
    const prev = previous.find((v) => v.components.map((c) => `${c.qty} ${c.item}`).join(' + ') === line);
    return { label: lines.length > 1 ? prev?.label || auto : '', components: components.length ? components : [{ qty: 1, item: product.name }] };
  });
}

export function Carta() {
  const { products, user, settings, reload, toast, publishCatalog } = useApp();
  const [edit, setEdit] = useState<Product | null>(null);
  const isAdmin = user?.role === 'admin';
  const cloudOn = settings.cloudEnabled && !!settings.apiKey;

  const toggle = async (p: Product) => {
    await saveProduct({ ...p, available: !p.available });
    await reload();
    publishCatalog();
  };

  const move = async (p: Product, dir: -1 | 1) => {
    const same = products.filter((x) => x.category === p.category);
    const i = same.findIndex((x) => x.id === p.id);
    const other = same[i + dir];
    if (!other) return;
    await saveProduct({ ...p, sort: other.sort });
    await saveProduct({ ...other, sort: p.sort });
    await reload();
    publishCatalog();
  };

  return (
    <div className="page">
      <div className="page-head">
        <h1>Carta y precios</h1>
        {isAdmin && (
          <div className="actions">
            <button
              className="btn"
              data-testid="apply-voyant-catalog"
              onClick={async () => {
                if (!confirm('Reemplaza la carta de esta caja y la publica para todas las cajas y /pedir (si la nube está activa). ¿Continuar?')) return;
                await applyVoyantCatalog();
                await reload();
                if (cloudOn) await publishCatalog();
                toast({
                  kind: 'ok',
                  text: cloudOn
                    ? 'Carta Voyant aplicada (sin Gin): 9 productos + 4 promos'
                    : 'Carta Voyant aplicada (sin Gin): 9 productos + 4 promos (sólo en esta caja)',
                });
              }}
            >
              Aplicar carta Voyant definitiva
            </button>
            <button
              className="btn primary big"
              data-testid="product-new"
              onClick={() =>
                setEdit({ id: '', name: '', detail: '', category: 'tragos', price: 0, available: true, sort: Math.max(0, ...products.map((p) => p.sort)) + 1, variants: [] })
              }
            >
              + Nueva bebida
            </button>
          </div>
        )}
      </div>
      {!isAdmin && <div className="banner">Como cajero podés agotar o habilitar productos. Precios y carta los edita un admin.</div>}
      {CATEGORIES.map((c) => (
        <div key={c.id} className="card">
          <h3 className={`group-title cat-${c.id}`}>{c.label}</h3>
          <table className="table carta">
            <thead>
              <tr>
                <th>Producto</th>
                <th className="num">General</th>
                <th className="num">Con vaso</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {products
                .filter((p) => p.category === c.id)
                .map((p) => (
                  <tr key={p.id} className={p.available ? '' : 'out'} data-testid={`row-${p.id}`}>
                    <td>
                      <b>{p.name}</b> {p.detail && <small className="muted">{p.detail}</small>}
                      {p.hours && <small className="tag">{formatHours(p.hours)}</small>}
                      {p.variants.length > 0 && (
                        <div className="small muted">
                          {p.variants.map((v) => v.label || v.components.map((cc) => `${cc.qty} ${cc.item}`).join(' + ')).join(' | ')}
                        </div>
                      )}
                    </td>
                    <td className="num big">{money(p.price)}</td>
                    <td className="num">{typeof p.priceVaso === 'number' ? money(p.priceVaso) : <span className="muted">—</span>}</td>
                    <td className="actions-cell">
                      <button className={`btn small ${p.available ? 'ok' : 'bad'}`} onClick={() => toggle(p)} data-testid={`avail-${p.id}`}>
                        {p.available ? 'Disponible' : 'AGOTADO'}
                      </button>
                      {isAdmin && (
                        <>
                          <button className="btn small" onClick={() => move(p, -1)} aria-label="Subir">
                            <ArrowUp className="ic" size={15} />
                          </button>
                          <button className="btn small" onClick={() => move(p, 1)} aria-label="Bajar">
                            <ArrowDown className="ic" size={15} />
                          </button>
                          <button className="btn small" onClick={() => setEdit(p)} data-testid={`edit-${p.id}`}>
                            Editar
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      ))}
      {edit && (
        <ProductEditor
          product={edit}
          onClose={() => setEdit(null)}
          onSaved={async (p) => {
            await saveProduct(p);
            await reload();
            publishCatalog();
            toast({ kind: 'ok', text: `${p.name} guardado` });
            setEdit(null);
          }}
        />
      )}
    </div>
  );
}

function ProductEditor({ product, onClose, onSaved }: { product: Product; onClose: () => void; onSaved: (p: Product) => void }) {
  const [p, setP] = useState<Product>(product);
  const [variants, setVariants] = useState(variantsToText(product));
  const [labels, setLabels] = useState<string[]>(product.variants.map((v) => v.label));
  const parsed = textToVariants(variants, p, product.variants);
  const multi = parsed.length > 1;

  const save = () => {
    if (!p.name.trim()) return;
    if (!(p.price >= 0)) return;
    const hours = p.hours?.trim() ?? '';
    if (hours && !/^\d{2}:\d{2}-\d{2}:\d{2}$/.test(hours)) {
      alert('Horario inválido. Usá formato HH:MM-HH:MM (ej. 18:00-21:00) o dejalo vacío.');
      return;
    }
    const vs = parsed.map((v, i) => ({ ...v, label: multi ? labels[i]?.trim() || v.label : '' }));
    // si la única variante es "1 <el mismo producto>", no hace falta guardarla
    const trivial = vs.length === 1 && vs[0].components.length === 1 && vs[0].components[0].qty === 1 && vs[0].components[0].item === p.name.trim();
    onSaved({
      ...p,
      id: p.id || uid(),
      name: p.name.trim(),
      detail: p.detail?.trim(),
      hours: hours || undefined,
      priceVaso: typeof p.priceVaso === 'number' ? p.priceVaso : undefined,
      variants: trivial ? [] : vs,
    });
  };

  return (
    <Modal title={product.id ? `Editar ${product.name}` : 'Nueva bebida'} onClose={onClose} wide>
      <div className="form-grid">
        <label className="field">
          <span>Nombre (sale en el ticket)</span>
          <input autoFocus value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} data-testid="pe-name" />
        </label>
        <label className="field">
          <span>Detalle (opcional)</span>
          <input value={p.detail ?? ''} onChange={(e) => setP({ ...p, detail: e.target.value })} placeholder="Ej: Lata 473ml" />
        </label>
        <MoneyInput label="Precio GENERAL (FREE)" value={p.price} onChange={(v) => setP({ ...p, price: v ?? 0 })} testId="pe-price" />
        <MoneyInput
          label="Precio CON VASO / STAFF (vacío = sin beneficio)"
          value={typeof p.priceVaso === 'number' ? p.priceVaso : null}
          onChange={(v) => setP({ ...p, priceVaso: v === null ? undefined : v })}
          testId="pe-price-vaso"
        />
        <label className="field">
          <span>Horario (opcional, ej. 18:00-21:00)</span>
          <input value={p.hours ?? ''} onChange={(e) => setP({ ...p, hours: e.target.value })} placeholder="18:00-21:00" data-testid="pe-hours" />
        </label>
        <label className="field">
          <span>Categoría</span>
          <select value={p.category} onChange={(e) => setP({ ...p, category: e.target.value as Category })}>
            {CATEGORIES.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="field">
        <span>Composición para stock (opcional). Una línea por opción; "+" separa bebidas.</span>
        <textarea
          rows={3}
          value={variants}
          onChange={(e) => setVariants(e.target.value)}
          placeholder={'Ej. promo fija:  2 Cerveza Schneider\nEj. promo a elección (una línea por opción):\n2 Fernet Branca con Coca\n1 Fernet Branca con Coca + 1 Vodka Skyy + Pomelo'}
        />
      </label>
      {multi && (
        <div className="field">
          <span>Botones que ve el cajero al vender</span>
          {parsed.map((v, i) => (
            <input
              key={i}
              value={labels[i] ?? v.label}
              onChange={(e) => setLabels((l) => Object.assign([...l], { [i]: e.target.value }))}
              placeholder={v.label}
            />
          ))}
        </div>
      )}
      <div className="actions">
        <button className="btn primary huge" onClick={save} data-testid="pe-save">
          Guardar
        </button>
        {product.id && (
          <button className="btn danger" onClick={() => confirm(`¿Eliminar ${product.name} de la carta?`) && onSaved({ ...product, deleted: true, available: false })}>
            Eliminar
          </button>
        )}
      </div>
    </Modal>
  );
}
