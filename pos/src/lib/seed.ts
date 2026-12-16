import type { Product, User, Variant } from './types';

const self = (item: string, qty = 1): Variant[] => [{ label: '', components: [{ item, qty }] }];

/** Carta precargada para Voyant Groove Vol. 4 (100% editable desde "Carta"). */
export function seedProducts(): Product[] {
  let sort = 0;
  const p = (
    id: string,
    name: string,
    detail: string,
    category: Product['category'],
    price: number,
    variants: Variant[] = []
  ): Product => ({ id, name, detail, category, price, available: true, sort: sort++, variants });

  return [
    p('fernet', 'Fernet Branca con Coca', 'Vaso 500cc', 'tragos', 10000),
    p('gin-tonic', 'Gin Tonic', '', 'tragos', 12000),
    p('gin-soda', 'Gin Soda', '', 'tragos', 12000),
    p('vodka-speed', 'Vodka Skyy + Speed', '', 'tragos', 8500),
    p('vodka-pomelo', 'Vodka Skyy + Pomelo', '', 'tragos', 7500),
    p('heineken', 'Cerveza Heineken', 'Lata 473ml', 'cervezas', 8000),
    p('schneider', 'Cerveza Schneider', 'Lata 473ml', 'cervezas', 6500),
    p('coca', 'Coca-Cola', '500ml', 'sinalcohol', 5000),
    p('agua', 'Agua Mineral', '500ml', 'sinalcohol', 4500),
    p('promo-tardeo-schneider', 'Promo Tardeo: 2x Schneider', '', 'promos', 11000, self('Cerveza Schneider', 2)),
    p('promo-tardeo-fernet-vodka', 'Promo Tardeo: 2x Fernet o Vodka Pomelo', '', 'promos', 15000, [
      { label: '2 Fernet', components: [{ item: 'Fernet Branca con Coca', qty: 2 }] },
      {
        label: '1 Fernet + 1 Vodka Pomelo',
        components: [
          { item: 'Fernet Branca con Coca', qty: 1 },
          { item: 'Vodka Skyy + Pomelo', qty: 1 },
        ],
      },
      { label: '2 Vodka Pomelo', components: [{ item: 'Vodka Skyy + Pomelo', qty: 2 }] },
    ]),
    p('combo-madrugada', 'Combo Madrugada: Agua + Speed', '', 'promos', 6500, [
      {
        label: '',
        components: [
          { item: 'Agua Mineral', qty: 1 },
          { item: 'Speed (lata)', qty: 1 },
        ],
      },
    ]),
    p('last-call', 'Last Call: 2x Schneider', '', 'promos', 10000, self('Cerveza Schneider', 2)),
  ];
}

export function seedUsers(): User[] {
  return [
    { id: 'admin', name: 'Organizador', role: 'admin', pin: '1234' },
    { id: 'cajero', name: 'Cajero Barra', role: 'cajero', pin: '0000' },
  ];
}
