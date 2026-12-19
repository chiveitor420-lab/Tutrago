import type { Product, User } from './types';
import { VOYANT_PRODUCTS } from './voyant';

/** Carta precargada para Voyant Groove Vol. 4 (100% editable desde "Carta"). */
export function seedProducts(): Product[] {
  return structuredClone(VOYANT_PRODUCTS);
}

export function seedUsers(): User[] {
  return [
    { id: 'admin', name: 'Organizador', role: 'admin', pin: '1234' },
    { id: 'cajero', name: 'Cajero Barra', role: 'cajero', pin: '0000' },
  ];
}
