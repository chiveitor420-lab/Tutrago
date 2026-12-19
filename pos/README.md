# TuTrago POS — Barra, comandas y caja (piloto Voyant Groove Vol. 4)

POS de barra **offline-first**: venta en 1 toque, comanda impresa en térmica de **58 mm ESC/POS**,
apertura/movimientos/anulaciones/arqueo, **Ticket Z**, stock, vuelto, backup automático.
Todo se guarda en el dispositivo (IndexedDB): **vende aunque no haya Internet**.

Opcional, con la nube (Vercel + Postgres): varias cajas sincronizadas, panel en vivo para el
organizador (`/panel`), carta compartida, cobro con **QR de Mercado Pago** por el monto exacto
y **pedidos desde el celular** del público (`/pedir`). Si la red se cae, la caja sigue y
sube lo pendiente cuando vuelve.

> Vive aparte del monorepo (`apps/`, `packages/` no se tocaron) para no depender de
> Postgres/Redis/Nest el sábado.

## Correrlo

```bash
cd pos
npm install
npm start            # build + servidor en http://localhost:4173  (abrir en Chrome o Edge)
```

- Desarrollo: `npm run dev` (+ `npm run api` para la API local) · Tests: `npm test` (lógica + API
  contra Postgres) y `npm run e2e` (Chrome real: festival, impresoras, nube con 2 cajas, MP, pedidos QR,
  panel, offline). Los tests de API/e2e usan un Postgres de docker:
  `docker run -d --name tutrago-pos-testdb -e POSTGRES_PASSWORD=tt -e POSTGRES_DB=tt -p 54329:5432 postgres:16-alpine`.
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

## Publicar en Vercel (una vez)

1. `cd pos && npx vercel login` y después `npx vercel link` (proyecto nuevo `tutrago-pos`, root = `pos`).
2. Base de datos: en el panel de Vercel → Storage → **Neon (Postgres)** → conectar al proyecto
   (crea `DATABASE_URL`). Las tablas se crean solas en el primer uso.
3. Variables de entorno (Production):
   - `POS_API_KEY`: clave larga al azar (es la "clave de caja" que se carga en Ajustes y en `/panel`).
   - `PANEL_KEY`: otra clave, **sólo lectura**, para el panel en vivo (no puede tocar precios ni ventas).
   - `MP_ACCESS_TOKEN`: Access Token de la cuenta de Mercado Pago del organizador (opcional).
4. `npx vercel deploy --prod`.
5. En cada caja (entrando como admin): Ajustes → Nube → clave de caja, letra (A, B…), **Probar
   conexión**, activar "Sincronizar". En la caja principal: **Publicar carta de esta caja**.
6. Después del ensayo: Ajustes → Nube → **Borrar datos de la nube** (la carta queda) para que el
   panel del sábado arranque en cero.

Sin Vercel también funciona: `npm start` en la notebook (sólo offline, sin panel/MP/pedidos QR).

### Abrir la caja (modo kiosco)

`launchers/iniciar-caja-windows.bat` (doble clic) o `launchers/iniciar-caja-linux.sh`: abre Chrome
a pantalla completa con un perfil propio y **imprime sin diálogo** (`--kiosk-printing`).
Editá la `URL` adentro si el dominio de Vercel es otro.

## Pantallas

- **Vender**: grilla por categoría (Tragos, Cervezas, Sin Alcohol, Promos). Tocás bebidas →
  tocás **EFECTIVO / MP QR / POSNET** → se guarda, se numera y se imprime la comanda. Atajos de
  notebook: F1/F2/F3 cobran, Esc vacía. Botón **Agotar…** para pausar productos al toque.
  La promo "2x Fernet o Vodka Pomelo" pregunta la combinación (para que el stock cierre).
- **Caja**: totales por medio de pago, unidades por producto y **unidades físicas** (promos
  desglosadas: 1 "Last Call" = 2 Schneider), ingresos/egresos con motivo, anulación con motivo,
  reimpresión, **Cerrar caja / Arqueo** (ciego para cajeros, configurable), Ticket Z,
  CSV ventas / CSV resumen / JSON. Al cerrar se baja el CSV de ventas como backup automático.
- **Stock**: cargás cuántas unidades hay (latas, vasos) y se descuenta solo con cada venta, promos
  desglosadas. Los botones avisan "quedan N" / "SIN STOCK".
- **Carta** (admin): precios, nombres, orden, composición de promos, alta/baja.
- **Ajustes**: impresora y **ticket de prueba**, papel 58/80 mm, avance de papel, corte;
  caja (vuelto, copias, backup automático); nube y pagos; evento; arqueo ciego; PIN admin para
  anular; usuarios; backup/restauración; cartel A4 con el QR de pedidos.
- **Vuelto**: al tocar Efectivo se abre la calculadora ("paga con" → vuelto en grande). Enter o
  EXACTO cobra sin vuelto. Se puede apagar en Ajustes → Caja.
- **MP QR** (con nube + `MP_ACCESS_TOKEN`): muestra un QR por el monto exacto y registra la venta
  sola cuando el pago se acredita (con el número de operación en el ticket). Si algo falla,
  "Ya vi el pago" confirma a mano. Si se recarga la página a mitad del cobro, se retoma el mismo
  QR; al tocar Cancelar se consulta una última vez por si el pago justo entró. Nunca duplica.
- **Pedidos QR**: el público escanea el cartel, arma el pedido en `/pedir` y recibe un código
  (ej. `K27`). En la caja aparece "📱 Pedidos QR (n)" → Cargar y cobrar → al cliente le figura
  "cobrado". Al cargarlo queda reservado para esa caja (otra no lo puede cobrar); si se vacía sin
  cobrar, vuelve a la lista. Los precios los pone el servidor, no el celular; límite anti-spam por
  IP. Si el aviso de "cobrado" no sale por falta de red, se reintenta solo.
- **Panel en vivo** (`/panel`): totales por medio de pago, ventas por hora, cajas en línea,
  unidades, más vendidos y últimas ventas de todas las cajas. Tarjeta aparte "Cortesías X / Tope".
- **Cortesías** (admin, con nube; reemplaza los tickets de papel de DJs/staff): tope global de la
  noche, pausar/activar todo, alta por persona (código automático tipo `MATEO-7K` o manual) o carga
  rápida pegando `Nombre, Cantidad` por renglón, `+1/-1`, pausar a alguien, **Copiar link
  WhatsApp** (`/pedir?c=CODIGO`) y registro en vivo. Regla: 1 consumición = 1 bebida individual
  (promos afuera salvo que se habiliten). En `/pedir` la persona ve "Hola X · Te quedan N de M",
  sólo las bebidas permitidas y con stock, pide a $0 y muestra el código; cuando la barra entrega,
  el celular pasa a **ENTREGADO**. En la caja el pedido aparece como **CORTESÍA · Nombre** y se
  entrega con un botón (no se puede cobrar ni agrandar). Plan B sin celular: botón **Cortesía ($0)**
  en Vender, con el código de la persona o con PIN admin (este anda sin Internet y puede pasar el
  tope). Contabilidad: se guarda con `method: 'cortesia'` y total $0: no entra en Efectivo/MP/Posnet
  ni en el efectivo esperado del arqueo, sí descuenta stock y se imprime la comanda. En Caja, Ticket
  Z y CSV figuran aparte: "Cortesías entregadas: N unidades (valor carta $X)". Los canjes se
  descuentan en una transacción con bloqueo (nadie se pasa del cupo ni del tope aunque toquen dos
  veces); si la barra cancela el pedido, vence, o se anula la venta, el crédito vuelve solo.
  Para que la barra vea los pedidos, "Recibir pedidos desde el celular" tiene que estar activo.

## Impresora térmica

**Impresora del evento: Dualtek 58HB6** (58 mm, 5V/1A). No hay ficha pública del modelo; por
el formato es una portátil USB + Bluetooth ESC/POS. Probar en este orden: Bluetooth BLE
(celular/tablet Android con Chrome) → Serie/Bluetooth clásico (emparejada en Windows) →
Navegador con el driver instalado (USB) usando el lanzador kiosco.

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

## Límites conocidos

- Mercado Pago está probado contra un MP **simulado**: hay que hacer un cobro real chico con el
  token de la cuenta antes del evento.
- El stock es por caja (cada dispositivo descuenta lo suyo); el panel suma las unidades de todas.
- La carta compartida es "gana el último que publica".
- Impresión probada con impresoras **simuladas** (USB, BLE, serie, bridge y diálogo del navegador);
  **falta la prueba con la Dualtek real** (checklist de arriba).

## Voyant Groove Vol. 4 · configuración definitiva

- **Switch de tarifa (`GENERAL (FREE)` vs `CON VASO / STAFF`)**: visible arriba del catálogo (atajo **F4**). Por defecto arranca en `GENERAL (FREE)` y vuelve automáticamente a `GENERAL` al confirmar o vaciar el pedido.
- **Pedidos mixtos por línea**: cada línea con beneficio tiene el chip `GRAL` / `VASO` que pasa 1 unidad a la otra tarifa.
- **Presets de un toque (Admin)**:
  - **Carta → `Aplicar carta Voyant definitiva`**: reemplaza la carta por los 10 ítems + Vaso Merch (inactivo) + 4 promos (sin `Combo Agua + Speed` ni `2x Vodka`) y la publica en la nube si está activa.
  - **Stock → `Cargar stock inicial Voyant`**: cargar en **UNA sola caja (la principal)** porque el panel suma el stock de todas.
  - **Cortesías → `Cargar nómina Voyant (37 códigos · 160)`**: aplica las 37 entradas exactas, tope global `160`, excluye promos 2x, restringe `BAR1`/`BAR2`/`CAJA1`/`PUERTA` a sólo `Coca-Cola`, deja `VIP01`–`VIP12` en `RESERVA` sin Agua Mineral (sin re-pausar VIPs ya habilitados).
- **Protección de Agua Mineral (300 iniciales)**: bloqueo automático en cortesías si el stock restante baja de `200` botellas (sigue habilitada para venta paga). En `/panel`: semáforo verde (`>= 220`), amarillo (`< 220`), rojo (`< 200`).
- **Meta de `/panel`**: `$10.200.000` en barra (`$12.634.000` global incluyendo `$2.434.000` netos de 56 entradas online en Tickean). Muestra también desglose `GENERAL` vs `CON VASO / STAFF` (cantidad, monto y descontado) y cortesías usadas sobre `160`.
- **PINs / Organizadores**: PIN Admin `1234` sólo para **Ignacio Rivarola, Martín Brocco y Andrés "Andy" Ramírez**. Cajeros operan con PIN `0000`.

### Checklist de puesta en marcha en producción

1. Deploy de `tutrago-pos` en Vercel.
2. Recargar cada caja **2 veces** (actualización del service worker).
3. Entrar como Admin → **Ajustes** → verificar nube OK.
4. **Carta** → **Aplicar carta Voyant definitiva**.
5. **Stock** → **Cargar stock inicial Voyant** (sólo en la caja principal).
6. **Cortesías** → **Cargar nómina Voyant (37 códigos · 160)**.
7. Abrir `/panel` y confirmar meta, desglose por tarifa, `0 / 160` cortesías y semáforo de Agua en verde (`300`).
8. Hacer 1 venta de prueba y anularla.
