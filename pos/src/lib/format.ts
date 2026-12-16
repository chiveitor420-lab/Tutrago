export function money(n: number): string {
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(Math.round(n));
  return `${sign}$${abs.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;
}

/** Diferencia con signo explícito: +$1.000 / -$500 / $0 */
export function signedMoney(n: number): string {
  if (n === 0) return '$0';
  return (n > 0 ? '+' : '') + money(n);
}

export function pad2(n: number) {
  return n.toString().padStart(2, '0');
}

export function dateTime(iso: string): string {
  const d = new Date(iso);
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function time(iso: string): string {
  const d = new Date(iso);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function ticketStr(n: number): string {
  return n.toString().padStart(4, '0');
}

/** Parsea "12.500", "12500", "$ 12.500" -> 12500 */
export function parseMoney(s: string): number {
  const clean = s.replace(/[^\d-]/g, '');
  const n = parseInt(clean, 10);
  return Number.isFinite(n) ? n : NaN;
}
