export type Role = 'admin' | 'cajero';
export type PayMethod = 'efectivo' | 'mp' | 'tarjeta';
export type Category = 'tragos' | 'cervezas' | 'sinalcohol' | 'promos';

export const CATEGORIES: { id: Category; label: string }[] = [
  { id: 'tragos', label: 'Tragos' },
  { id: 'cervezas', label: 'Cervezas' },
  { id: 'sinalcohol', label: 'Sin Alcohol' },
  { id: 'promos', label: 'Promos' },
];

export const PAY_METHODS: { id: PayMethod; label: string; short: string }[] = [
  { id: 'efectivo', label: 'Efectivo', short: 'EFECTIVO' },
  { id: 'mp', label: 'Mercado Pago QR', short: 'MP QR' },
  { id: 'tarjeta', label: 'Posnet / Tarjeta', short: 'POSNET' },
];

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
}

export interface Sale {
  id: string;
  ticketNo: number;
  shiftId: string;
  createdAt: string;
  userId: string;
  operator: string;
  items: SaleItem[];
  total: number;
  method: PayMethod;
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
};
