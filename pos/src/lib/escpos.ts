/** Conversión de un Receipt a bytes ESC/POS estándar (Epson-compatible, comanderas 58/80 mm). */
import type { Receipt } from './receipt';

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

export function toEscPos(r: Receipt): Uint8Array {
  const out: number[] = [];
  const push = (...b: number[]) => out.push(...b);
  const text = (s: string) => {
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      out.push(c >= 0x20 && c <= 0x7e ? c : 0x3f);
    }
  };

  push(ESC, 0x40); // ESC @  init
  push(ESC, 0x74, 0x00); // ESC t 0  code page PC437 (ASCII seguro)
  push(ESC, 0x32); // ESC 2  interlineado por defecto

  for (const l of r.lines) {
    if (l.kind === 'feed') {
      push(ESC, 0x64, Math.min(255, l.n));
      continue;
    }
    const align = l.align === 'center' ? 1 : l.align === 'right' ? 2 : 0;
    const w = Math.min(8, Math.max(1, l.w ?? 1));
    const h = Math.min(8, Math.max(1, l.h ?? 1));
    push(ESC, 0x61, align); // ESC a n
    push(ESC, 0x45, l.bold ? 1 : 0); // ESC E n
    push(GS, 0x21, ((w - 1) << 4) | (h - 1)); // GS ! n
    text(l.text);
    push(LF);
  }
  // reset estilo
  push(ESC, 0x61, 0, ESC, 0x45, 0, GS, 0x21, 0);
  // avance de papel para cortar a mano
  if (r.feed > 0) push(ESC, 0x64, Math.min(255, r.feed));
  if (r.cut) push(GS, 0x56, 0x42, 0x00); // GS V B 0  corte parcial
  return new Uint8Array(out);
}

/** Pulso de apertura de cajón (si hubiera cajón conectado a la impresora). */
export const OPEN_DRAWER = new Uint8Array([ESC, 0x70, 0x00, 0x19, 0xfa]);
