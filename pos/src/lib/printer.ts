/**
 * Drivers de impresión. Orden de preferencia según la conexión elegida en Ajustes:
 *  - usb:    WebUSB directo (Chrome/Edge; en Android con OTG también)
 *  - serial: Web Serial (USB-serie o Bluetooth clásico emparejado que crea un puerto COM)
 *  - ble:    Web Bluetooth (impresoras BLE chinas tipo PT-210 / MTP-II / Goojprt)
 *  - bridge: bridge local HTTP (bridge/print-bridge.mjs) -> /dev/usb/lp0 o red TCP 9100
 *  - system: diálogo de impresión del navegador con ticket formateado a 58/80 mm
 * Si la vía directa falla, siempre queda el fallback "system".
 */
import { toEscPos } from './escpos';
import type { Receipt } from './receipt';
import type { Settings, Transport } from './types';

export const TRANSPORT_LABELS: Record<Transport, string> = {
  system: 'Navegador (diálogo de impresión)',
  usb: 'USB directo (WebUSB)',
  serial: 'Serie / Bluetooth clásico (Web Serial)',
  ble: 'Bluetooth BLE (Web Bluetooth)',
  bridge: 'Bridge local (HTTP)',
};

export type PrinterState = { connected: boolean; name?: string; error?: string; busy: boolean };

type Listener = (s: PrinterState) => void;

// UUIDs BLE habituales en impresoras térmicas portátiles
const BLE_SERVICES = [
  0x18f0,
  0xff00,
  0xffe0,
  0xfee7,
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455',
  '0000ae30-0000-1000-8000-00805f9b34fb',
  '000018f0-0000-1000-8000-00805f9b34fb',
];

const nav: any = typeof navigator !== 'undefined' ? navigator : {};

export function transportSupported(t: Transport): boolean {
  switch (t) {
    case 'usb':
      return !!nav.usb;
    case 'serial':
      return !!nav.serial;
    case 'ble':
      return !!nav.bluetooth;
    default:
      return true;
  }
}

class PrinterManager {
  private state: PrinterState = { connected: false, busy: false };
  private listeners = new Set<Listener>();
  private usbDevice: any = null;
  private usbEndpoint = 1;
  private usbInterface = 0;
  private serialPort: any = null;
  private serialWriter: any = null;
  private bleChar: any = null;
  private bleDevice: any = null;
  private queue: Promise<unknown> = Promise.resolve();

  getState() {
    return this.state;
  }
  subscribe(l: Listener) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  private set(p: Partial<PrinterState>) {
    this.state = { ...this.state, ...p };
    for (const l of this.listeners) l(this.state);
  }

  /** Reconecta sin pedir permiso a dispositivos ya autorizados (USB / Serie). */
  async autoConnect(settings: Settings) {
    try {
      if (settings.transport === 'usb' && nav.usb) {
        const devs = await nav.usb.getDevices();
        if (devs[0]) await this.openUsb(devs[0]);
      } else if (settings.transport === 'serial' && nav.serial) {
        const ports = await nav.serial.getPorts();
        if (ports[0]) await this.openSerial(ports[0], settings.baudRate);
      } else if (settings.transport === 'system' || settings.transport === 'bridge') {
        this.set({ connected: true, name: TRANSPORT_LABELS[settings.transport], error: undefined });
      }
    } catch (e: any) {
      this.set({ connected: false, error: e?.message ?? String(e) });
    }
  }

  /** Pide al usuario elegir la impresora (debe llamarse desde un click). */
  async connect(settings: Settings) {
    await this.disconnect();
    try {
      switch (settings.transport) {
        case 'usb': {
          if (!nav.usb) throw new Error('Este navegador no soporta WebUSB (usá Chrome o Edge)');
          const dev = await nav.usb.requestDevice({ filters: [] });
          await this.openUsb(dev);
          break;
        }
        case 'serial': {
          if (!nav.serial) throw new Error('Este navegador no soporta Web Serial (usá Chrome o Edge)');
          const port = await nav.serial.requestPort({});
          await this.openSerial(port, settings.baudRate);
          break;
        }
        case 'ble': {
          if (!nav.bluetooth) throw new Error('Este navegador no soporta Web Bluetooth (Chrome en Android/Windows/Mac)');
          const dev = await nav.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: BLE_SERVICES });
          await this.openBle(dev);
          break;
        }
        case 'bridge': {
          const r = await fetch(settings.bridgeUrl.replace(/\/$/, '') + '/status');
          if (!r.ok) throw new Error(`Bridge respondió ${r.status}`);
          const j = await r.json().catch(() => ({}));
          this.set({ connected: true, name: `Bridge ${j.target ?? ''}`.trim(), error: undefined });
          break;
        }
        case 'system':
          this.set({ connected: true, name: TRANSPORT_LABELS.system, error: undefined });
          break;
      }
    } catch (e: any) {
      const msg = e?.name === 'NotFoundError' ? 'No se eligió ninguna impresora' : e?.message ?? String(e);
      this.set({ connected: false, error: msg });
      throw new Error(msg);
    }
  }

  async disconnect() {
    try {
      if (this.serialWriter) {
        this.serialWriter.releaseLock();
        this.serialWriter = null;
      }
      if (this.serialPort) await this.serialPort.close().catch(() => {});
      if (this.usbDevice?.opened) await this.usbDevice.close().catch(() => {});
      if (this.bleDevice?.gatt?.connected) this.bleDevice.gatt.disconnect();
    } catch {
      /* noop */
    }
    this.usbDevice = this.serialPort = this.bleChar = this.bleDevice = null;
    this.set({ connected: false, name: undefined });
  }

  private async openUsb(dev: any) {
    if (!dev.opened) await dev.open();
    if (dev.configuration === null) await dev.selectConfiguration(1);
    let found: { iface: number; ep: number } | null = null;
    for (const iface of dev.configuration.interfaces) {
      for (const alt of iface.alternates) {
        const ep = alt.endpoints.find((e: any) => e.direction === 'out' && e.type === 'bulk');
        if (ep && (!found || alt.interfaceClass === 7)) found = { iface: iface.interfaceNumber, ep: ep.endpointNumber };
      }
    }
    if (!found) throw new Error('La impresora USB no expone un endpoint de salida');
    try {
      await dev.claimInterface(found.iface);
    } catch (e: any) {
      throw new Error(
        'No se pudo tomar la impresora USB (otro driver la está usando). En Linux: sudo rmmod usblp. En Windows usá "Navegador" o Web Serial. ' +
          (e?.message ?? '')
      );
    }
    this.usbDevice = dev;
    this.usbInterface = found.iface;
    this.usbEndpoint = found.ep;
    this.set({ connected: true, name: dev.productName || 'Impresora USB', error: undefined });
  }

  private async openSerial(port: any, baudRate: number) {
    if (!port.writable) await port.open({ baudRate });
    this.serialPort = port;
    this.serialWriter = port.writable.getWriter();
    const info = port.getInfo?.() ?? {};
    this.set({ connected: true, name: info.usbProductId ? `Serie USB ${info.usbVendorId}:${info.usbProductId}` : 'Puerto serie / BT', error: undefined });
  }

  private async openBle(dev: any) {
    const server = await dev.gatt.connect();
    const services = await server.getPrimaryServices();
    let ch: any = null;
    for (const s of services) {
      const chars = await s.getCharacteristics().catch(() => []);
      ch = chars.find((c: any) => c.properties.writeWithoutResponse || c.properties.write);
      if (ch) break;
    }
    if (!ch) throw new Error('No se encontró una característica de escritura en la impresora BLE');
    this.bleDevice = dev;
    this.bleChar = ch;
    dev.addEventListener?.('gattserverdisconnected', () => this.set({ connected: false, error: 'Bluetooth desconectado' }));
    this.set({ connected: true, name: dev.name || 'Impresora BLE', error: undefined });
  }

  private async writeBytes(settings: Settings, bytes: Uint8Array) {
    switch (settings.transport) {
      case 'usb': {
        if (!this.usbDevice) throw new Error('Impresora USB no conectada');
        const r = await this.usbDevice.transferOut(this.usbEndpoint, bytes);
        if (r.status !== 'ok') throw new Error(`USB: ${r.status}`);
        return;
      }
      case 'serial': {
        if (!this.serialWriter) throw new Error('Impresora serie no conectada');
        await this.serialWriter.write(bytes);
        return;
      }
      case 'ble': {
        if (!this.bleChar) throw new Error('Impresora Bluetooth no conectada');
        const noResp = this.bleChar.properties.writeWithoutResponse;
        const chunk = noResp ? 20 : 180;
        for (let i = 0; i < bytes.length; i += chunk) {
          const part = bytes.slice(i, i + chunk);
          if (noResp) {
            await this.bleChar.writeValueWithoutResponse(part);
            await new Promise((r) => setTimeout(r, 8));
          } else await this.bleChar.writeValue(part);
        }
        return;
      }
      case 'bridge': {
        const r = await fetch(settings.bridgeUrl.replace(/\/$/, '') + '/print', {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: bytes as any,
        });
        if (!r.ok) throw new Error(`Bridge: ${r.status} ${await r.text().catch(() => '')}`);
        return;
      }
    }
  }

  /**
   * Imprime un ticket. Devuelve el método usado. Si la vía directa falla, lanza el
   * error (para que la UI ofrezca reimprimir / fallback) salvo que fallbackOnError.
   */
  print(settings: Settings, receipt: Receipt, opts: { fallbackOnError?: boolean } = {}): Promise<'direct' | 'system'> {
    const job = this.queue.then(async () => {
      this.set({ busy: true });
      try {
        if (settings.transport === 'system') {
          printHtml(receipt, settings);
          return 'system' as const;
        }
        try {
          await this.writeBytes(settings, toEscPos(receipt));
          this.set({ error: undefined, connected: true });
          return 'direct' as const;
        } catch (e: any) {
          const msg = e?.message ?? String(e);
          this.set({ error: msg, connected: false });
          // un reintento de reconexión silenciosa para USB / serie
          if (settings.transport === 'usb' || settings.transport === 'serial') {
            try {
              await this.disconnect();
              await this.autoConnect(settings);
              await this.writeBytes(settings, toEscPos(receipt));
              this.set({ error: undefined, connected: true });
              return 'direct' as const;
            } catch {
              /* sigue al fallback */
            }
            this.set({ error: msg, connected: false });
          }
          if (opts.fallbackOnError) {
            printHtml(receipt, settings);
            return 'system' as const;
          }
          throw new Error(msg);
        }
      } finally {
        this.set({ busy: false });
      }
    });
    this.queue = job.catch(() => {});
    return job;
  }
}

export const printer = new PrinterManager();

// ------------------------------------------------------------------
// Fallback: HTML maquetado exactamente igual, para el diálogo del navegador.
// Con Chrome iniciado con --kiosk-printing imprime directo sin diálogo.
// ------------------------------------------------------------------

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function receiptHtml(r: Receipt, settings: Settings): string {
  const contentMm = settings.paperWidth === 80 ? 72 : 48;
  // ancho de un carácter monoespaciado ≈ 0.6em
  const fontMm = contentMm / (r.columns * 0.6);
  const rows = r.lines
    .map((l) => {
      if (l.kind === 'feed') return `<div style="height:${l.n * 1.2}em"></div>`;
      const w = l.w ?? 1;
      const h = l.h ?? 1;
      const style = [
        `text-align:${l.align ?? 'left'}`,
        l.bold ? 'font-weight:900' : '',
        w === h && w > 1 ? `font-size:${w}em;line-height:1.1` : '',
        h > w ? `transform:scaleY(${h});transform-origin:top left;height:${1.2 * h}em` : '',
      ]
        .filter(Boolean)
        .join(';');
      return `<div class="l" style="${style}">${esc(l.text) || '&nbsp;'}</div>`;
    })
    .join('');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Ticket</title><style>
@page { size: ${settings.paperWidth}mm auto; margin: 0; }
html,body { margin:0; padding:0; background:#fff; color:#000; }
body { width:${contentMm}mm; padding: 2mm ${(settings.paperWidth - contentMm) / 2}mm; font-family: "DejaVu Sans Mono","Courier New",monospace; font-size:${fontMm.toFixed(3)}mm; }
.l { white-space:pre; line-height:1.2; overflow:hidden; }
.feed { height:${settings.feedLines * 1.2}em; }
</style></head><body>${rows}<div class="feed"></div></body></html>`;
}

export function printHtml(r: Receipt, settings: Settings) {
  if (typeof document === 'undefined') return;
  document.getElementById('tt-print-frame')?.remove();
  const f = document.createElement('iframe');
  f.id = 'tt-print-frame';
  f.setAttribute('aria-hidden', 'true');
  Object.assign(f.style, { position: 'fixed', right: '0', bottom: '0', width: '0', height: '0', border: '0' });
  document.body.appendChild(f);
  const doc = f.contentDocument!;
  doc.open();
  doc.write(receiptHtml(r, settings));
  doc.close();
  (window as any).__lastPrintHtml = receiptHtml(r, settings); // usado por los tests e2e
  setTimeout(() => {
    try {
      f.contentWindow?.focus();
      f.contentWindow?.print();
    } catch {
      /* noop */
    }
  }, 50);
}
