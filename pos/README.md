# TuTrago POS — Barra, comandas y caja (piloto Voyant Groove Vol. 4)

POS de barra **offline-first** para una sola caja: venta en 1 toque, comanda impresa en
térmica de **58 mm ESC/POS**, apertura/movimientos/anulaciones/arqueo y **Ticket Z**.
Todo se guarda en el dispositivo (IndexedDB). No necesita Internet ni servidor.

> Vive aparte del monorepo (`apps/`, `packages/` no se tocaron) para no depender de
> Postgres/Redis/Nest el sábado.

## Correrlo

```bash
cd pos
npm install
npm start            # build + servidor en http://localhost:4173  (abrir en Chrome o Edge)
```

- Desarrollo: `npm run dev` · Tests: `npm test` (unitarios) y `npm run e2e` (Chrome real, recorrido completo).
- Una vez abierta, la app queda cacheada (service worker): funciona aunque se caiga el WiFi/4G
  y aunque se recargue la pestaña. Instalable como app (ícono "Instalar" de Chrome).
- Imprimir sin diálogo con el fallback del navegador: abrir Chrome con
  `google-chrome --kiosk-printing http://localhost:4173` (Windows: `chrome.exe --kiosk-printing ...`).

### Usuarios precargados

| Usuario        | Rol                  | PIN  |
|----------------|----------------------|------|
| Cajero Barra   | Cajero / Barra       | 0000 |
| Organizador    | Admin / Organizador  | 1234 |

**Cambiá los PIN en Ajustes → Usuarios antes del evento.**

## Pantallas

- **Vender**: grilla por categoría (Tragos, Cervezas, Sin Alcohol, Promos). Tocás bebidas →
  tocás **EFECTIVO / MP QR / POSNET** → se guarda, se numera y se imprime la comanda. Atajos de
  notebook: F1/F2/F3 cobran, Esc vacía. Botón **Agotar…** para pausar productos al toque.
  La promo "2x Fernet o Vodka Pomelo" pregunta la combinación (para que el stock cierre).
- **Caja**: totales por medio de pago, unidades por producto y **unidades físicas** (promos
  desglosadas: 1 "Last Call" = 2 Schneider), ingresos/egresos con motivo, anulación con motivo,
  reimpresión, **Cerrar caja / Arqueo** (ciego para cajeros, configurable), Ticket Z,
  CSV ventas / CSV resumen / JSON. Al cerrar se baja el CSV de ventas como backup automático.
- **Carta** (admin): precios, nombres, orden, composición de promos, alta/baja.
- **Ajustes**: impresora y **ticket de prueba**, papel 58/80 mm, avance de papel, corte;
  evento; arqueo ciego; PIN admin para anular; usuarios; backup/restauración.

## Impresora térmica

Conexiones (Ajustes → Impresora):

| Conexión | Cuándo |
|---|---|
| **Bluetooth BLE** | Comanderas portátiles chinas (PT-210, MTP-II, Goojprt…) desde Chrome en Android o notebook. |
| **Serie / Bluetooth clásico** | Impresora BT emparejada en Windows/Mac (crea puerto COM) o USB que aparece como puerto serie. |
| **USB directo (WebUSB)** | USB en Chrome. Linux: `sudo rmmod usblp`. Windows: necesita driver WinUSB (Zadig) → mejor usar "Navegador". |
| **Navegador** | Fallback universal: impresora instalada en el sistema, ticket maquetado a 58 mm. Papel 58 mm, márgenes "Ninguno". |
| **Bridge local** | `npm run bridge -- --device /dev/usb/lp0` o `--tcp 192.168.0.50:9100` (impresora de red). |

Formato: 32 columnas en 58 mm (48 en 80 mm), todo en ASCII (sin acentos, para que no salgan
símbolos raros), número de comanda en 3x, ítems en doble alto, precios alineados a la
derecha, avance de papel configurable para cortar a mano, corte de guillotina opcional.
Si una impresión falla, la venta **igual queda guardada**, sale un aviso rojo con
"Reintentar" y queda marcada "sin imprimir" en Caja para reimprimirla.

## Checklist de prueba física (viernes 18/12)

1. `npm start` en la notebook/tablet de caja, abrir en Chrome, entrar como **Cajero (0000)**.
2. Abrir caja con el cambio real.
3. Ajustes → elegir conexión → **Conectar** → **Imprimir ticket de prueba**. Verificar:
   la regla `1234…012` entra justa en una línea, precios alineados, `#0000` grande, sobra
   papel para cortar. Si la regla se corta, bajar "Columnas por línea" (algunas son de 30).
4. Vender: 2 Fernet + 1 Schneider en **Efectivo**, la promo 2x Fernet/Vodka en **MP QR**,
   Last Call + Coca en **Posnet**. Cada una debe imprimir al instante.
5. Recargar la página en medio de un pedido: no se pierde nada, el correlativo sigue.
6. Apagar y prender la impresora → "Reintentar" en el aviso / Reimprimir desde Caja.
7. Caja: anular una venta con motivo, cargar un egreso ("Pago de hielo").
8. Cerrar caja contando el efectivo → ver diferencias → **Ticket Z** impreso.
9. Ajustes → **Descargar backup completo** (hacerlo también al final del sábado).

## Decisiones tomadas por defecto (se cambian fácil)

El brief pedía una entrevista de estilo antes de codear; para llegar al viernes se eligió:

- **Stack**: React + Vite, PWA offline, datos en IndexedDB del navegador. Sin backend.
- **Estética**: modo oscuro de alto contraste, lima neón + un color por categoría y por medio
  de pago. **Todos los colores y tamaños están en `src/theme.css`**.
- **Flujo**: una sola pantalla, el botón del medio de pago cobra e imprime (1 toque).
  Pantalla verde/azul/violeta gigante con el número de comanda + beep al cobrar.
- **Arqueo**: ciego para cajeros (no ven lo esperado hasta cerrar); el admin ve todo.
- **Numeración**: correlativa global (no se reinicia entre cajas).

## Pendiente / fuera de alcance del sábado

- **Pedido por QR desde el celular**: no se hizo (necesita servidor). El monorepo ya
  tiene un flujo de pedido por celular (`apps/client-app` + `apps/api`) para retomar después.
- Una sola caja por dispositivo: dos tablets no se sincronizan entre sí.
- Probado con Chrome real y una impresora **simulada** (Web Serial falso + bridge a archivo);
  **falta la prueba con la impresora térmica real** (checklist de arriba).
