/**
 * Servidor local de la API (mismo código que Vercel). Uso: npm run api
 * Variables: DATABASE_URL, POS_API_KEY, MP_ACCESS_TOKEN o MP_MOCK=1, API_PORT (8787)
 */
import http from 'node:http';
import { route } from '../api/_lib/router.js';

const port = Number(process.env.API_PORT ?? 8787);

http
  .createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const request = new Request(`http://localhost:${port}${req.url}`, {
      method: req.method,
      headers: req.headers as Record<string, string>,
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body,
    });
    const r = await route(request);
    res.writeHead(r.status, Object.fromEntries(r.headers.entries()));
    res.end(Buffer.from(await r.arrayBuffer()));
  })
  .listen(port, () => console.log(`TuTrago API local en http://localhost:${port}/api`));
