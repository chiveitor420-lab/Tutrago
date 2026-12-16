import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { beepError, beepOk, vibrate } from './lib/feedback';
import { printer, type PrinterState } from './lib/printer';
import { saleReceipt, type Receipt } from './lib/receipt';
import * as store from './lib/store';
import type { Movement, Product, Sale, Settings, Shift, User } from './lib/types';

export type View = 'pos' | 'caja' | 'carta' | 'ajustes';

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
  const settingsRef = useRef<Settings | null>(null);
  settingsRef.current = settings;

  const reload = useCallback(async () => {
    const [s, us, ps, sh, nt] = await Promise.all([
      store.loadSettings(),
      store.loadUsers(),
      store.loadProducts(),
      store.getOpenShift(),
      store.nextTicketNo(),
    ]);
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
      const r = saleReceipt(sale, s, opts);
      try {
        await printer.print(s, r);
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
    await store.saveSettings(next);
    setSettings(next);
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
    [ready, settings, users, products, user, shift, sales, movements, nextTicket, view, printerState, toasts, online, login, logout, reload, updateSettings, toast, dismiss, printReceipt, printSale, feedback]
  );

  return <AppCtx.Provider value={value}>{children}</AppCtx.Provider>;
}
