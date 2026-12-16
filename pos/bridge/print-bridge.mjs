#!/usr/bin/env node
/**
 * Bridge de impresión local (opcional, sin dependencias).
 * Recibe bytes ESC/POS por HTTP desde el POS y los manda a la impresora.
 *
 *   node bridge/print-bridge.mjs --device /dev/usb/lp0     (Linux, impresora USB)
 *   node bridge/print-bridge.mjs --tcp 192.168.0.50:9100   (impresora de red / WiFi)
 *   node bridge/print-bridge.mjs --file /tmp/tickets.bin   (pruebas: guarda los bytes)
 *   opcional: --port 9123
 *
 * En el POS: Ajustes > Impresora > "Bridge local (HTTP)" > Conectar.
 */
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith('--') ? [...acc, [a.slice(2), arr[i + 1]]] : acc), [])
);
const port = Number(args.port ?? 9123);
const target = args.tcp ? `tcp:${args.tcp}` : args.device ? `device:${args.device}` : args.file ? `file:${args.file}` : null;
if (!target) {
  console.error('Uso: node bridge/print-bridge.mjs --device /dev/usb/lp0 | --tcp IP:9100 | --file salida.bin [--port 9123]');
  process.exit(1);
}

function send(buf) {
  return new Promise((resolve, reject) => {
    if (args.tcp) {
      const [host, p] = args.tcp.split(':');
      const sock = net.createConnection({ host, port: Number(p ?? 9100) }, () => sock.end(buf));
      sock.setTimeout(5000, () => sock.destroy(new Error('Timeout conectando a la impresora')));
      sock.on('close', (hadErr) => (hadErr ? null : resolve()));
      sock.on('error', reject);
    } else if (args.device) {
      fs.writeFile(args.device, buf, (e) => (e ? reject(e) : resolve()));
    } else {
      fs.appendFile(args.file, buf, (e) => (e ? reject(e) : resolve()));
    }
  });
}

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Private-Network': 'true',
};

http
  .createServer((req, res) => {
    if (req.method === 'OPTIONS') return res.writeHead(204, cors).end();
    if (req.method === 'GET' && req.url === '/status') {
      res.writeHead(200, { ...cors, 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, target }));
    }
    if (req.method === 'POST' && req.url === '/print') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', async () => {
        const buf = Buffer.concat(chunks);
        try {
          await send(buf);
          console.log(new Date().toLocaleTimeString(), `impreso ${buf.length} bytes -> ${target}`);
          res.writeHead(200, cors).end('ok');
        } catch (e) {
          console.error('ERROR', e.message);
          res.writeHead(500, cors).end(e.message);
        }
      });
      return;
    }
    res.writeHead(404, cors).end();
  })
  .listen(port, '127.0.0.1', () => console.log(`TuTrago print bridge en http://localhost:${port} -> ${target}`));
