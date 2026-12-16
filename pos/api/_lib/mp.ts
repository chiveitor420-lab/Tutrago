/**
 * Cobro con Mercado Pago vía Checkout Pro: se crea una preferencia con el monto exacto
 * y se muestra su link como QR. El cliente lo escanea con la app de MP (o la cámara) y paga.
 * La caja consulta el estado buscando pagos por external_reference.
 *
 * Variables: MP_ACCESS_TOKEN (de la cuenta de MP del organizador).
 *            MP_MOCK=1 sólo para pruebas locales (simula los pagos).
 */
import { HttpError } from './db.js';

const API = 'https://api.mercadopago.com';
const mock = new Map<string, { amount: number; paid: boolean }>();

export const isMock = () => process.env.MP_MOCK === '1';

function token() {
  const t = process.env.MP_ACCESS_TOKEN;
  if (!t) throw new HttpError(503, 'Mercado Pago no configurado (falta MP_ACCESS_TOKEN)');
  return t;
}

export async function mpCreate(ref: string, amount: number, title: string) {
  if (isMock()) {
    mock.set(ref, { amount, paid: false });
    return { ref, amount, url: `https://www.mercadopago.com.ar/checkout/v1/redirect?pref_id=MOCK-${ref}`, mock: true };
  }
  const expires = new Date(Date.now() + 10 * 60_000).toISOString();
  const r = await fetch(`${API}/checkout/preferences`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json', 'X-Idempotency-Key': ref },
    body: JSON.stringify({
      items: [{ id: ref, title, quantity: 1, unit_price: amount, currency_id: 'ARS' }],
      external_reference: ref,
      expires: true,
      expiration_date_to: expires,
      payment_methods: { installments: 1 },
      statement_descriptor: 'TUTRAGO',
    }),
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpError(502, `Mercado Pago: ${j?.message ?? r.status}`);
  return { ref, amount, url: j.init_point as string, preferenceId: j.id as string };
}

export async function mpStatus(ref: string): Promise<{ status: 'pending' | 'approved' | 'rejected'; paymentId?: string; amount?: number }> {
  if (isMock()) {
    const m = mock.get(ref);
    if (!m) throw new HttpError(404, 'Cobro inexistente');
    return m.paid ? { status: 'approved', paymentId: `MOCK${ref.slice(0, 6)}`, amount: m.amount } : { status: 'pending' };
  }
  const r = await fetch(`${API}/v1/payments/search?external_reference=${encodeURIComponent(ref)}&sort=date_created&criteria=desc`, {
    headers: { Authorization: `Bearer ${token()}` },
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpError(502, `Mercado Pago: ${j?.message ?? r.status}`);
  const results: any[] = j.results ?? [];
  const ok = results.find((p) => p.status === 'approved');
  if (ok) return { status: 'approved', paymentId: String(ok.id), amount: ok.transaction_amount };
  if (results.length && results.every((p) => p.status === 'rejected' || p.status === 'cancelled')) return { status: 'rejected' };
  return { status: 'pending' };
}

export function mockPay(ref: string) {
  if (!isMock()) throw new HttpError(404, 'No disponible');
  const m = mock.get(ref);
  if (!m) throw new HttpError(404, 'Cobro inexistente');
  m.paid = true;
  return { ok: true };
}
