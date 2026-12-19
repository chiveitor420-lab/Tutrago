export type Role = 'admin' | 'cajero';
export type PayMethod = 'efectivo' | 'mp' | 'tarjeta';
export type Category = 'tragos' | 'cervezas' | 'sinalcohol' | 'promos' | 'extras';
export type Tarifa = 'general' | 'vaso_voyant';
export type SaleTarifa = Tarifa | 'mixta';

export const TARIFA_LABEL: Record<Tarifa, string> = {
  general: 'GENERAL (FREE)',
  vaso_voyant: 'CON VASO / STAFF',
};

/** Medio con el que se registra una venta: los de cobro + cortesía ($0, no suma a caja). */
export type SaleMethod = PayMethod | 'cortesia';

export const CATEGORIES: { id: Category; label: string }[] = [
  { id: 'tragos', label: 'Tragos' },
  { id: 'cervezas', label: 'Cervezas' },
  { id: 'sinalcohol', label: 'Sin Alcohol' },
  { id: 'promos', label: 'Promos' },
  { id: 'extras', label: 'Extras' },
];

export const PAY_METHODS: { id: PayMethod; label: string; short: string }[] = [
  { id: 'efectivo', label: 'Efectivo', short: 'EFECTIVO' },
  { id: 'mp', label: 'Mercado Pago QR', short: 'MP QR' },
  { id: 'tarjeta', label: 'Posnet / Tarjeta', short: 'POSNET' },
];

export function methodLabel(m: string): string {
  if (m === 'cortesia') return 'Cortesía';
  return PAY_METHODS.find((p) => p.id === m)?.label ?? m;
}
export function methodShort(m: string): string {
  if (m === 'cortesia') return 'CORTESIA';
  return PAY_METHODS.find((p) => p.id === m)?.short ?? m;
}

export interface User {
  id: string;
  name: string;
  role: Role;
  pin: string;
}

/** Unidad física que se descuenta del stock (ej. "Cerveza Schneider" x2). */
export interface Component {
  item: string;
  qty: number;
}

/** Una forma de armar el producto. Si hay más de una, se elige al venderlo. */
export interface Variant {
  label: string;
  components: Component[];
}

export interface Product {
  id: string;
  name: string;
  detail?: string;
  category: Category;
  price: number; // ARS enteros
  /** Precio con Vaso Voyant o pulsera Staff/Anticipada (undefined = sin beneficio). */
  priceVaso?: number;
  /** Franja horaria opcional "HH:MM-HH:MM" (vacío = siempre disponible). */
  hours?: string;
  available: boolean;
  sort: number;
  /** Vacío = el producto cuenta como 1 unidad de sí mismo. */
  variants: Variant[];
  deleted?: boolean;
}

export interface SaleItem {
  productId: string;
  name: string;
  unitPrice: number;
  qty: number;
  variantLabel?: string;
  components: Component[]; // por unidad
  /** Cortesías: precio de carta (unitPrice queda en 0). */
  listPrice?: number;
  /** Tarifa aplicada a la línea (no aplica a cortesías). */
  tarifa?: Tarifa;
  /** Descuento por unidad respecto del precio GENERAL. */
  discount?: number;
}

/** Datos de una consumición / cortesía entregada. */
export interface Courtesy {
  name: string;
  source: 'pedir' | 'pos-codigo' | 'pos-admin';
  code?: string;
  voucherId?: string;
  /** Canje registrado en la nube (si se anula la venta, el crédito vuelve al sincronizar). */
  redemptionId?: string;
  /** Admin que autorizó una cortesía sin código. */
  authorizedBy?: string;
}

export interface Sale {
  id: string;
  ticketNo: number;
  /** Código de caja (A, B…) cuando hay varias cajas. */
  device?: string;
  /** Pago de Mercado Pago verificado por la integración (id de pago). */
  mpPaymentId?: string;
  /** Pedido QR del cliente que originó la venta. */
  qrOrderId?: string;
  /** Vuelto entregado (efectivo). */
  cashGiven?: number;
  dirty?: 1;
  shiftId: string;
  createdAt: string;
  userId: string;
  operator: string;
  items: SaleItem[];
  total: number;
  method: SaleMethod;
  /** Tarifa de la venta (no aplica a cortesías). */
  tarifa?: SaleTarifa;
  /** Descuento total aplicado respecto del precio GENERAL. */
  discount?: number;
  courtesy?: Courtesy;
  printed: boolean;
  voided?: { at: string; by: string; reason: string };
}

export interface Movement {
  id: string;
  shiftId: string;
  type: 'ingreso' | 'egreso';
  amount: number;
  reason: string;
  at: string;
  by: string;
  dirty?: 1;
}

export interface Counted {
  efectivo: number;
  mp: number;
  tarjeta: number;
}

export interface Shift {
  id: string;
  number: number;
  openedAt: string;
  openedBy: string;
  operator: string;
  openingCash: number;
  status: 'open' | 'closed';
  closedAt?: string;
  closedBy?: string;
  counted?: Counted;
  notes?: string;
  device?: string;
  dirty?: 1;
}

/** Stock físico por unidad (ej. "Cerveza Schneider"). */
export interface StockEntry {
  count: number; // unidades contadas en setAt
  setAt: string;
  alert: number; // avisar cuando queden <= alert
}

export type Transport = 'system' | 'usb' | 'serial' | 'ble' | 'bridge';

export interface Settings {
  eventName: string;
  eventSubtitle: string;
  barName: string;
  ticketFooter: string;
  paperWidth: 58 | 80;
  columns: number;
  feedLines: number;
  cut: boolean;
  autoPrint: boolean;
  transport: Transport;
  baudRate: number;
  bridgeUrl: string;
  blindCount: boolean;
  voidNeedsAdminPin: boolean;
  sound: boolean;
  // --- caja ---
  cashChange: boolean;
  copies: number;
  autoBackup: boolean;
  autoBackupMinutes: number;
  autoBackupSales: number;
  // --- nube (opcional) ---
  cloudEnabled: boolean;
  apiBase: string;
  apiKey: string;
  deviceCode: string;
  deviceName: string;
  mpEnabled: boolean;
  qrOrdersEnabled: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  eventName: 'Voyant Groove Vol. 4',
  eventSubtitle: 'Festival de Musica Electronica - Sab 19/12/2026',
  barName: 'Barra Principal',
  ticketFooter: 'Retira tu trago en barra. Gracias!',
  paperWidth: 58,
  columns: 32,
  feedLines: 4,
  cut: false,
  autoPrint: true,
  transport: 'system',
  baudRate: 9600,
  bridgeUrl: 'http://localhost:9123',
  blindCount: true,
  voidNeedsAdminPin: false,
  sound: true,
  cashChange: true,
  copies: 1,
  autoBackup: true,
  autoBackupMinutes: 60,
  autoBackupSales: 50,
  cloudEnabled: false,
  apiBase: '',
  apiKey: '',
  deviceCode: '',
  deviceName: 'Caja principal',
  mpEnabled: false,
  qrOrdersEnabled: false,
};

export function ticketLabel(s: { ticketNo: number; device?: string }): string {
  const n = s.ticketNo.toString().padStart(4, '0');
  return s.device ? `${s.device}-${n}` : n;
}
