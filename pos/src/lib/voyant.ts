import type { Product, Variant } from './types';

export const BAR_GOAL = 10_200_000;
export const GLOBAL_GOAL = 12_634_000;
export const TICKEAN_NET = 2_434_000;
export const TICKEAN_TICKETS = 56;
export const COURTESY_TOTAL = 160;
export const WATER_ITEM = 'Agua Mineral';
export const WATER_YELLOW = 220;
export const WATER_RED = 200;
/** Piso de stock para habilitar cortesías (mantener en sync con api/_lib/vouchers.ts). */
export const COURTESY_STOCK_FLOOR: Record<string, number> = { [WATER_ITEM]: WATER_RED };
export const ORGANIZERS = ['Ignacio Rivarola', 'Martín Brocco', 'Andrés "Andy" Ramírez'];
export const ORGANIZERS_NOTE = `Sólo Organizadores: ${ORGANIZERS.slice(0, -1).join(', ')} y ${ORGANIZERS[ORGANIZERS.length - 1]}. Cajeros operan con PIN 0000.`;
export const VASO_BANNER =
  '¿Tenés Vaso Voyant o pulsera Staff/Anticipada? -$3.000 en tragos · -$1.500 en birras/Coca · -$1.000 en agua en caja';

const self = (item: string, qty = 1): Variant[] => [{ label: '', components: [{ item, qty }] }];

/** Indica si una fecha (hora local) está dentro de una franja "HH:MM-HH:MM" (fin exclusivo, soporta cruce de medianoche). */
export function inHours(hours?: string, d = new Date()): boolean {
  if (!hours) return true;
  const m = hours.trim().match(/^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/);
  if (!m) return true;
  const start = Number(m[1]) * 60 + Number(m[2]);
  const end = Number(m[3]) * 60 + Number(m[4]);
  const cur = d.getHours() * 60 + d.getMinutes();
  if (start === end) return true;
  if (start < end) return cur >= start && cur < end;
  return cur >= start || cur < end;
}

export function formatHours(hours?: string): string {
  const m = hours?.trim().match(/^(\d{2}:\d{2})-(\d{2}:\d{2})$/);
  return m ? `${m[1]} a ${m[2]} hs` : hours ?? '';
}

function buildCatalog(): Product[] {
  let sort = 0;
  const p = (
    id: string,
    name: string,
    detail: string,
    category: Product['category'],
    price: number,
    opts: { priceVaso?: number; available?: boolean; hours?: string; variants?: Variant[] } = {}
  ): Product => ({
    id,
    name,
    detail,
    category,
    price,
    ...(opts.priceVaso !== undefined ? { priceVaso: opts.priceVaso } : {}),
    ...(opts.hours ? { hours: opts.hours } : {}),
    available: opts.available ?? true,
    sort: sort++,
    variants: opts.variants ?? [],
  });

  return [
    p('fernet', 'Fernet Branca con Coca', 'Vaso 500cc', 'tragos', 14000, { priceVaso: 11000 }),
    p('vermut', 'Vermut Carpano con Soda', '500cc', 'tragos', 13000, { priceVaso: 10000 }),
    p('vodka-speed', 'Vodka Skyy + Speed', '500cc', 'tragos', 13000, { priceVaso: 10000 }),
    p('vodka-pomelo', 'Vodka Skyy + Pomelo', '500cc', 'tragos', 11500, { priceVaso: 8500 }),
    p('heineken', 'Cerveza Heineken', 'Lata 473ml', 'cervezas', 10000, { priceVaso: 8500 }),
    p('schneider', 'Cerveza Schneider', 'Lata 473ml', 'cervezas', 8500, { priceVaso: 7000 }),
    p('coca', 'Coca-Cola', 'Vaso 500cc', 'sinalcohol', 6500, { priceVaso: 5000 }),
    p('agua', 'Agua Mineral', '500ml', 'sinalcohol', 6000, { priceVaso: 5000 }),
    p('vaso-merch', 'Vaso Voyant', 'Vacío / Merch', 'extras', 5000, { available: false }),
    p('promo-tardeo-vermut', 'Tardeo: 2x Vermut Carpano', '18 a 21 hs', 'promos', 22000, {
      priceVaso: 16000,
      hours: '18:00-21:00',
      variants: self('Vermut Carpano con Soda', 2),
    }),
    p('promo-tardeo-fernet', 'Tardeo: 2x Fernet', '18 a 21 hs', 'promos', 24000, {
      priceVaso: 18000,
      hours: '18:00-21:00',
      variants: self('Fernet Branca con Coca', 2),
    }),
    p('promo-tardeo-schneider', 'Tardeo: 2x Schneider', '18 a 21 hs', 'promos', 15000, {
      priceVaso: 12000,
      hours: '18:00-21:00',
      variants: self('Cerveza Schneider', 2),
    }),
    p('last-call', 'Last Call: 2x Schneider', '04:30 a 05:30', 'promos', 11000, {
      priceVaso: 11000,
      hours: '04:30-05:30',
      available: false,
      variants: self('Cerveza Schneider', 2),
    }),
  ];
}

export const VOYANT_PRODUCTS: Product[] = buildCatalog();

export const VOYANT_STOCK: Record<string, { count: number; alert: number }> = {
  'Fernet Branca con Coca': { count: 1020, alert: 100 },
  'Vermut Carpano con Soda': { count: 180, alert: 30 },
  'Vodka Skyy + Speed': { count: 192, alert: 48 },
  'Vodka Skyy + Pomelo': { count: 135, alert: 24 },
  'Cerveza Heineken': { count: 192, alert: 24 },
  'Cerveza Schneider': { count: 96, alert: 12 },
  'Coca-Cola': { count: 379, alert: 50 },
  'Agua Mineral': { count: 300, alert: 220 },
};

export interface DepotItem {
  id: string;
  name: string;
  presentation: string;
  qty: number;
  unit: string;
  unitCostArs: number;
  note: string;
}

/** Inventario físico consolidado de bultos e insumos (Apertura 19D, sin Gin). */
export const VOYANT_DEPOT_INVENTORY: DepotItem[] = [
  { id: 'fernet_branca_750', name: 'Fernet Branca 750ml', presentation: '11 cajas x12 + 4 sueltas · 102 L', qty: 136, unit: 'bot.', unitCostArs: 13945.34, note: 'Rinde 1.020 vasos (100 ml)' },
  { id: 'carpano_rosso_1000', name: 'Vermut Carpano Rosso 1L', presentation: '3 cajas x6 · 18 L', qty: 18, unit: 'bot.', unitCostArs: 4823.86, note: 'Rinde 180 vasos (100 ml)' },
  { id: 'vodka_skyy_750', name: 'Vodka Skyy 750ml', presentation: '4 cajas x6 · 18 L', qty: 24, unit: 'bot.', unitCostArs: 7455.0, note: '300 dosis compartidas Speed/Pomelo' },
  { id: 'heineken_473', name: 'Cerveza Heineken 473ml', presentation: '8 packs x24', qty: 192, unit: 'latas', unitCostArs: 2165.63, note: 'Pagado · Wydler' },
  { id: 'schneider_473', name: 'Cerveza Schneider 473ml', presentation: '4 packs x24 (Sáb AM)', qty: 96, unit: 'latas', unitCostArs: 1333.33, note: 'Editable según compra final' },
  { id: 'coca_cola_2250', name: 'Coca-Cola 2.25L', presentation: '26 packs x6 · 351 L', qty: 156, unit: 'bot.', unitCostArs: 4406.41, note: 'Fernet + 379 vasos Coca 500cc' },
  { id: 'speed_xl_473', name: 'Speed Energizante XL 473ml', presentation: '4 packs x24', qty: 96, unit: 'latas', unitCostArs: 1008.33, note: 'Rinde 192 vasos (1/2 lata)' },
  { id: 'pomelo_manaos_2250', name: 'Gaseosa Pomelo Manaos 2.25L', presentation: '2 packs x6 · 27 L', qty: 12, unit: 'bot.', unitCostArs: 1363.33, note: 'Rinde 135 vasos (200 ml)' },
  { id: 'soda_2000', name: 'Soda 2L (Manaos + Simes)', presentation: '18 pagadas + 18 Sáb AM · 72 L', qty: 36, unit: 'bot.', unitCostArs: 1191.67, note: '100% liberada para Carpano (sin Gin Soda)' },
  { id: 'agua_500', name: 'Agua Mineral 500ml', presentation: '25 packs x12', qty: 300, unit: 'bot.', unitCostArs: 582.0, note: 'CRÍTICO: bloqueo cortesías si < 200 u.' },
  { id: 'bidones_staff_6l', name: 'Bidones Agua Staff 6L', presentation: '3 bidones · 18 L', qty: 3, unit: 'bidones', unitCostArs: 3000.0, note: 'Exclusivo hidratación interna Staff/Artistas' },
  { id: 'tonica_manaos_2250', name: 'Agua Tónica Manaos 2.25L', presentation: '4 packs x6 · 54 L', qty: 24, unit: 'bot.', unitCostArs: 1363.33, note: 'En resguardo depósito (sin Gin en carta)' },
  { id: 'freixenet_bonificado', name: 'Espumante Freixenet (Bonif. MDB)', presentation: '2 cajas x6', qty: 12, unit: 'bot.', unitCostArs: 0.0, note: 'Fuera de carta · verificar físico' },
  { id: 'vasos_500cc', name: 'Vasos Cristal Descartables 500cc', presentation: 'Pack mayorista MeLi', qty: 1200, unit: 'u.', unitCostArs: 79.17, note: 'Incentivar recarga en Vaso Voyant' },
  { id: 'hielo_alan', name: 'Hielo Rolos / Escamas (Hielo Alan)', presentation: '16 Rolos 15kg + 4 Escamas 18kg · 312 kg', qty: 20, unit: 'bolsas', unitCostArs: 8000.0, note: 'Refuerzo Tel: 11 2581-7777 (Piñeyro)' },
  { id: 'citricos_garnish', name: 'Cítricos Garnish (Limón + Naranja)', presentation: '4 kg limón + 3 kg naranja', qty: 7, unit: 'kg', unitCostArs: 2142.86, note: 'Verdulería Sáb AM (Carpano)' },
  { id: 'gin_blu_700', name: 'Gin Blu 700ml', presentation: 'NO COMPRADO', qty: 0, unit: 'bot.', unitCostArs: 0.0, note: 'Bebidas con Gin dadas de baja de la carta' },
];

/** Lista rápida: "Nombre, Cantidad[, CÓDIGO]" por renglón (también acepta tab o punto y coma). */
export function parseBulk(text: string): { name: string; quota: number; code?: string }[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const parts = l.split(/[,;\t]/).map((x) => x.trim());
      const name = parts[0];
      const n = parts[1] ? parseInt(parts[1], 10) : 1;
      return { name, quota: Number.isFinite(n) && n >= 0 ? n : 1, code: parts[2] || undefined };
    })
    .filter((x) => x.name);
}

export const VOYANT_VOUCHERS_TEXT = `Martin Brocco - Direccion & DJ 00hs, 10, MARTIN
Ignacio Rivarola - Direccion Barra, 10, IGNACIO
Tugu - DJ 18-20h, 4, TUGU
Mossa Otto - DJ 20-22h, 4, MOSSA
Temaqo - DJ 22-00h, 4, TEMAQO
Nwevo Sol - DJ 02-04h, 4, NWEVOSOL
Conde 01 - DJ 04-06h, 4, CONDE01
Ira Medicinal - Banda Vivo, 14, IRAMED
Pantalones Rotos - Banda Vivo, 13, PANTALONES
Denebe - Banda Vivo, 13, DENEBE
Andres Andy Ramirez - Barra, 4, ANDY
Jeronimo Piciana - Arte, 4, JERO
Alan Barmaymon - Stage, 4, ALAN
Javi Cardinale - Tecnica, 4, JAVI
Delfina Lago - Redes IG, 4, DELFI
Tomas Godoy - Mapping, 4, TOMAS
Bautista Berto - Mapping, 4, BAUTI
Marcos Camino - Rock, 4, MARCOS
Alessio Ambrosio - Sonido Rock, 4, ALESSIO
Serena Saavedra - TikTok, 4, SERENA
Tobias Carelli - Web Video, 4, TOBIAS
Bartender 1, 3, BAR1
Bartender 2, 3, BAR2
Cajera Turno, 3, CAJA1
Seguridad / Puerta, 3, PUERTA
Invitado VIP 01, 2, VIP01
Invitado VIP 02, 2, VIP02
Invitado VIP 03, 2, VIP03
Invitado VIP 04, 2, VIP04
Invitado VIP 05, 2, VIP05
Invitado VIP 06, 2, VIP06
Invitado VIP 07, 2, VIP07
Invitado VIP 08, 2, VIP08
Invitado VIP 09, 2, VIP09
Invitado VIP 10, 2, VIP10
Invitado VIP 11, 2, VIP11
Invitado VIP 12, 2, VIP12`;

export interface VoyantVoucherDef {
  name: string;
  quota: number;
  code: string;
  allowedCategories: string[];
  allowedProductIds: string[];
  allowPromos: false;
  note: string;
  active: boolean;
}

const STAFF_ONLY_COCA = new Set(['BAR1', 'BAR2', 'CAJA1', 'PUERTA']);
const isVipCode = (code: string) => /^VIP(0[1-9]|1[0-2])$/.test(code);

export const VOYANT_VOUCHERS: VoyantVoucherDef[] = parseBulk(VOYANT_VOUCHERS_TEXT).map((row) => {
  const code = row.code!;
  if (STAFF_ONLY_COCA.has(code)) {
    return {
      name: row.name,
      quota: row.quota,
      code,
      allowedCategories: [],
      allowedProductIds: ['coca'],
      allowPromos: false,
      note: 'Solo Coca-Cola',
      active: true,
    };
  }
  if (isVipCode(code)) {
    return {
      name: row.name,
      quota: row.quota,
      code,
      allowedCategories: ['tragos', 'cervezas'],
      allowedProductIds: ['coca'],
      allowPromos: false,
      note: 'RESERVA · habilitar si +200 asistentes',
      active: false,
    };
  }
  return {
    name: row.name,
    quota: row.quota,
    code,
    allowedCategories: ['tragos', 'cervezas', 'sinalcohol'],
    allowedProductIds: [],
    allowPromos: false,
    note: '',
    active: true,
  };
});
