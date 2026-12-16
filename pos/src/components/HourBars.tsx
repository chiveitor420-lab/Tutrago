import { money } from '../lib/format';

/** Ventas por hora: una serie, barras finas ancladas a la base, tooltip por barra. */
export function HourBars({ data }: { data: { key: string; label: string; count: number; amount: number }[] }) {
  if (!data.length) return <p className="muted">Sin ventas todavía.</p>;
  const max = Math.max(...data.map((d) => d.amount));
  const best = data.reduce((a, b) => (b.amount > a.amount ? b : a));
  return (
    <div className="hourbars" role="img" aria-label="Ventas por hora" data-testid="hourbars">
      {data.map((d) => (
        <div key={d.key} className="hb-col" title={`${d.label}: ${money(d.amount)} · ${d.count} ventas`}>
          <span className="hb-val">{d.key === best.key ? money(d.amount) : ''}</span>
          <div className="hb-track">
            <div className="hb-bar" style={{ height: `${Math.max(2, (d.amount / max) * 100)}%` }} />
          </div>
          <span className="hb-label">{d.label}</span>
        </div>
      ))}
    </div>
  );
}
