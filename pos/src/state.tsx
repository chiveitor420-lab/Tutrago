import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { beepError, beepOk, vibrate } from './lib/feedback';
import { printer, type PrinterState } from './lib/printer';
import { saleReceipt, type Receipt } from './lib/receipt';
import * as store from './lib/store';
import { pushCatalog, syncNow } from './lib/cloud';
import { download, stamp } from './lib/export';
import type { Movement, Product, Sale, Settings, Shift, StockEntry, User } from './lib/types';

export type View = 'pos' | 'caja' | 'stock' | 'carta' | 'cortesias' | 'ajustes';

export interface CloudStatus {
  state: 'off' | 'ok' | 'syncing' | 'error';
  lastSync?: string;
  pending: number;
  error?: string;
}

export interface Toast {
  id: number;
  kind: 'ok' | 'error' | 'info';
  text: string;
  action?: { label: string; run: () => void };
  sticky?: boolean;
}

interface Ctx {
  ready: boolean;
  settings: Settings;
  users: User[];
  products: Product[];
  user: User | null;
  shift: Shift | null;
  sales: Sale[];
  movements: Movement[];
  nextTicket: number;
  view: View;
  printerState: PrinterState;
  toasts: Toast[];
  online: boolean;
  cloud: CloudStatus;
  stock: Record<string, StockEntry>;
  remaining: Record<string, number>;
  syncCloud: () => Promise<void>;
  publishCatalog: () => Promise<void>;
  afterSale: () => void;
  setView: (v: View) => void;
  login: (u: User) => void;
  logout: () => void;
  reload: () => Promise<void>;
  updateSettings: (p: Partial<Settings>) => Promise<void>;
  toast: (t: Omit<Toast, 'id'>) => void;
  dismiss: (id: number) => void;
  printReceipt: (r: Receipt, opts?: { quiet?: boolean }) => Promise<boolean>;
  printSale: (s: Sale, opts?: { reprint?: boolean }) => Promise<boolean>;
  feedback: (ok: boolean) => void;
}

const AppCtx = createContext<Ctx>(null as any);
export const useApp = () => useContext(AppCtx);

const SESSION_KEY = 'tt-session-user';

export function AppProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [settings, setSettings] = useState<Settings>(null as any);
  const [users, setUsers] = useState<User[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [user, setUser] = useState<User | null>(null);
  const [shift, setShift] = useState<Shift | null>(null);
  const [sales, setSales] = useState<Sale[]>([]);
  const [movements, setMovements] = useState<Movement[]>([]);
  const [nextTicket, setNextTicket] = useState(1);
  const [view, setView] = useState<View>('pos');
  const [printerState, setPrinterState] = useState<PrinterState>(printer.getState());
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine);
  const [cloud, setCloud] = useState<CloudStatus>({ state: 'off', pending: 0 });
  const [stock, setStock] = useState<Record<string, StockEntry>>({});
  const [allSales, setAllSales] = useState<Sale[]>([]);
  const settingsRef = useRef<Settings | null>(null);
  settingsRef.current = settings;

  const reload = useCallback(async () => {
    const [s, us, ps, sh, nt, st, all] = await Promise.all([
      store.loadSettings(),
      store.loadUsers(),
      store.loadProducts(),
      store.getOpenShift(),
      store.nextTicketNo(),
      store.loadStock(),
      store.loadAllSales(),
    ]);
    setStock(st);
    setAllSales(all);
    setSettings(s);
    setUsers(us);
    setProducts(ps);
    setShift(sh ?? null);
    setNextTicket(nt);
    if (sh) {
      const d = await store.loadShiftData(sh.id);
      setSales(d.sales);
      setMovements(d.movements);
    } else {
      setSales([]);
      setMovements([]);
    }
    const sid = localStorage.getItem(SESSION_KEY);
    setUser((cur) => (cur ? us.find((u) => u.id === cur.id) ?? null : us.find((u) => u.id === sid) ?? null));
  }, []);

  useEffect(() => {
    (async () => {
      await store.ensureSeeded();
      try {
        await navigator.storage?.persist?.();
      } catch {
        /* noop */
      }
      // Auto-conexión por link (?key=...&code=A): activa nube y limpia la clave de la URL.
      try {
        const params = new URLSearchParams(location.search);
        const urlKey = params.get('key')?.trim();
        if (urlKey) {
          const cur = await store.loadSettings();
          const urlCode = params.get('code')?.trim().toUpperCase().slice(0, 2);
          await store.saveSettings({
            ...cur,
            apiKey: urlKey,
            cloudEnabled: true,
            qrOrdersEnabled: true,
            deviceCode: urlCode || cur.deviceCode || 'A',
          });
          params.delete('key');
          params.delete('code');
          const qs = params.toString();
          history.replaceState(null, '', `${location.pathname}${qs ? `?${qs}` : ''}${location.hash}`);
        }
      } catch {
        /* noop */
      }
      await reload();
      setReady(true);
      const s = await store.loadSettings();
      printer.autoConnect(s);
    })();
    const unsub = printer.subscribe(setPrinterState);
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      unsub();
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, [reload]);

  const toastSeq = useRef(0);
  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const toast = useCallback(
    (t: Omit<Toast, 'id'>) => {
      const id = ++toastSeq.current;
      setToasts((cur) => [...cur.slice(-3), { ...t, id }]);
      if (!t.sticky) setTimeout(() => dismiss(id), t.kind === 'error' ? 6000 : 2500);
    },
    [dismiss]
  );

  const feedback = useCallback((ok: boolean) => {
    if (!settingsRef.current?.sound) return;
    if (ok) {
      beepOk();
      vibrate(40);
    } else {
      beepError();
      vibrate(300);
    }
  }, []);

  const printReceipt = useCallback(
    async (r: Receipt, opts: { quiet?: boolean } = {}) => {
      const s = settingsRef.current!;
      try {
        await printer.print(s, r);
        if (!opts.quiet) toast({ kind: 'ok', text: 'Impreso' });
        return true;
      } catch (e: any) {
        feedback(false);
        toast({
          kind: 'error',
          sticky: true,
          text: `No imprimió: ${e?.message ?? e}`,
          action: { label: 'Imprimir por navegador', run: () => printer.print({ ...s, transport: 'system' }, r) },
        });
        return false;
      }
    },
    [toast, feedback]
  );

  const printSale = useCallback(
    async (sale: Sale, opts: { reprint?: boolean } = {}) => {
      const s = settingsRef.current!;
      const copies = opts.reprint ? 1 : Math.max(1, Math.min(3, s.copies || 1));
      const r = saleReceipt(sale, s, { ...opts, copy: copies > 1 ? 'CLIENTE' : undefined });
      try {
        await printer.print(s, r);
        for (let c = 2; c <= copies; c++) await printer.print(s, saleReceipt(sale, s, { ...opts, copy: c === 2 ? 'BARRA' : 'CONTROL' }));
        await store.markPrinted(sale.id, true);
        setSales((cur) => cur.map((x) => (x.id === sale.id ? { ...x, printed: true } : x)));
        return true;
      } catch (e: any) {
        feedback(false);
        toast({
          kind: 'error',
          sticky: true,
          text: `Ticket #${sale.ticketNo} NO se imprimió: ${e?.message ?? e}`,
          action: {
            label: 'Reintentar',
            run: () => {
              printer.print(s, saleReceipt(sale, s, { reprint: true }), { fallbackOnError: true }).then(async () => {
                await store.markPrinted(sale.id, true);
                setSales((cur) => cur.map((x) => (x.id === sale.id ? { ...x, printed: true } : x)));
              });
            },
          },
        });
        return false;
      }
    },
    [toast, feedback]
  );

  const updateSettings = useCallback(async (p: Partial<Settings>) => {
    const next = { ...settingsRef.current!, ...p };
    settingsRef.current = next;
    setSettings(next); // la UI responde al toque; se persiste enseguida
    await store.saveSettings(next);
  }, []);

  const login = useCallback((u: User) => {
    localStorage.setItem(SESSION_KEY, u.id);
    setUser(u);
    setView('pos');
  }, []);
  const logout = useCallback(() => {
    localStorage.removeItem(SESSION_KEY);
    setUser(null);
  }, []);

  // ---------------- nube ----------------
  const syncing = useRef(false);
  const syncCloud = useCallback(async () => {
    const s = settingsRef.current;
    if (!s?.cloudEnabled || !s.apiKey) {
      setCloud({ state: 'off', pending: 0 });
      return;
    }
    if (syncing.current) return;
    syncing.current = true;
    setCloud((c) => ({ ...c, state: 'syncing' }));
    try {
      const r = await syncNow(s);
      if (r.catalogUpdated) {
        if (r.event) {
          const next = { ...settingsRef.current!, ...r.event };
          await store.saveSettings(next);
          setSettings(next);
        }
        setProducts(await store.loadProducts());
      }
      setCloud({ state: 'ok', pending: r.pending, lastSync: new Date().toISOString() });
    } catch (e: any) {
      const d = await store.collectDirty().catch(() => null);
      setCloud((c) => ({ ...c, state: 'error', error: e?.message ?? String(e), pending: d ? d.sales.length + d.movements.length + d.shifts.length : c.pending }));
    } finally {
      syncing.current = false;
    }
  }, []);

  const publishCatalog = useCallback(async () => {
    const s = settingsRef.current;
    if (!s?.cloudEnabled || !s.apiKey) return;
    try {
      await pushCatalog(s);
    } catch (e: any) {
      toast({ kind: 'info', text: `Cambio de carta guardado en esta caja; se publica en la nube cuando vuelva la conexión (${e.message})` });
    }
  }, [toast]);

  useEffect(() => {
    if (!ready || !settings?.cloudEnabled) {
      setCloud({ state: 'off', pending: 0 });
      return;
    }
    syncCloud();
    const t = setInterval(syncCloud, 15_000);
    const on = () => syncCloud();
    window.addEventListener('online', on);
    return () => {
      clearInterval(t);
      window.removeEventListener('online', on);
    };
  }, [ready, settings?.cloudEnabled, settings?.apiKey, settings?.apiBase, syncCloud]);

  // ---------------- backup automático ----------------
  const autoBackup = useCallback(async (force = false) => {
    const s = settingsRef.current;
    if (!s?.autoBackup) return;
    const last = (await store.loadAutoBackupState()) ?? { at: new Date().toISOString(), salesAt: 0 };
    const count = (await store.loadAllSales()).length;
    const newSales = count - last.salesAt;
    const minutes = (Date.now() - new Date(last.at).getTime()) / 60_000;
    if (newSales <= 0 && !force) return;
    if (force || newSales >= s.autoBackupSales || minutes >= s.autoBackupMinutes) {
      download(`tutrago-autobackup-${stamp()}.json`, JSON.stringify(await store.exportAll()), 'application/json');
      await store.saveAutoBackupState({ at: new Date().toISOString(), salesAt: count });
    }
  }, []);

  useEffect(() => {
    if (!ready) return;
    store.loadAutoBackupState().then((st) => {
      if (!st) store.saveAutoBackupState({ at: new Date().toISOString(), salesAt: 0 });
    });
    const t = setInterval(() => autoBackup(), 60_000);
    return () => clearInterval(t);
  }, [ready, autoBackup]);

  const afterSale = useCallback(() => {
    autoBackup();
    if (settingsRef.current?.cloudEnabled) setTimeout(syncCloud, 300);
  }, [autoBackup, syncCloud]);

  const remaining = useMemo(() => store.stockRemaining(stock, allSales), [stock, allSales]);

  const value = useMemo<Ctx>(
    () => ({
      ready,
      settings,
      users,
      products,
      user,
      shift,
      sales,
      movements,
      nextTicket,
      view,
      printerState,
      toasts,
      online,
      cloud,
      stock,
      remaining,
      syncCloud,
      publishCatalog,
      afterSale,
      setView,
      login,
      logout,
      reload,
      updateSettings,
      toast,
      dismiss,
      printReceipt,
      printSale,
      feedback,
    }),
    [ready, settings, users, products, user, shift, sales, movements, nextTicket, view, printerState, toasts, online, cloud, stock, remaining, syncCloud, publishCatalog, afterSale, login, logout, reload, updateSettings, toast, dismiss, printReceipt, printSale, feedback]
  );

  return <AppCtx.Provider value={value}>{children}</AppCtx.Provider>;
}
