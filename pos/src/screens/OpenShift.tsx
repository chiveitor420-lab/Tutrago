import { useState } from 'react';
import { MoneyInput } from '../components/ui';
import { openShift } from '../lib/store';
import { useApp } from '../state';
import { TRANSPORT_LABELS } from '../lib/printer';

export function OpenShift() {
  const { user, reload, toast, feedback, printerState, settings, setView, afterSale } = useApp();
  const [amount, setAmount] = useState<number | null>(null);
  const [operator, setOperator] = useState(user?.name ?? '');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (amount === null) return toast({ kind: 'error', text: 'Ingresá el cambio inicial (puede ser 0)' });
    setBusy(true);
    try {
      await openShift(amount, user!, operator, settings.deviceCode);
      afterSale();
      feedback(true);
      toast({ kind: 'ok', text: 'Caja abierta. ¡Buena noche!' });
      await reload();
    } catch (e: any) {
      toast({ kind: 'error', text: e.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="center-screen">
      <div className="card narrow">
        <h1>Apertura de caja</h1>
        <p className="muted">Contá el cambio con el que arrancás y anotá quién está en la caja.</p>
        <label className="field">
          <span>Cajero / operador</span>
          <input value={operator} onChange={(e) => setOperator(e.target.value)} data-testid="open-operator" />
        </label>
        <MoneyInput label="Cambio inicial en efectivo" value={amount} onChange={setAmount} autoFocus testId="open-amount" />
        <button className="btn primary huge" disabled={busy} onClick={submit} data-testid="open-submit">
          Abrir caja
        </button>
        <div className={`printer-hint ${printerState.connected && !printerState.error ? 'ok' : 'bad'}`}>
          Impresora: {printerState.connected ? printerState.name : `sin conectar (${TRANSPORT_LABELS[settings.transport]})`}
          <button className="btn small" onClick={() => setView('ajustes')}>
            Configurar / ticket de prueba
          </button>
        </div>
      </div>
    </div>
  );
}
