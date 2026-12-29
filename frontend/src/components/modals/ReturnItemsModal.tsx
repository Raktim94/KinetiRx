import React, { useEffect, useRef, useState } from 'react';
import { checkoutApi, ApiError } from '../../lib/api';
import { CartItem, SaleLine, SalesRecord } from '../../types';
import { formatAmount, roundMoney } from '../../utils/region';
import { randomId } from '../../utils/random';

interface Props {
  currencySymbol: string;
  onClose: () => void;
  onAdd: (items: CartItem[]) => void;
}

const remaining = (l: SaleLine) => l.qty - l.returnedQty;

/** Returns are taken against the invoice line that was sold, never typed in. */
export const ReturnItemsModal: React.FC<Props> = ({ currencySymbol, onClose, onAdd }) => {
  const dialog = useRef<HTMLDialogElement>(null);
  const [invoice, setInvoice] = useState('');
  const [sales, setSales] = useState<SalesRecord[] | null>(null);
  const [status, setStatus] = useState<'idle' | 'loading'>('idle');
  const [error, setError] = useState('');
  const [picked, setPicked] = useState<Record<string, { qty: number; restock: boolean }>>({});

  useEffect(() => dialog.current?.showModal(), []);

  const search = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!invoice.trim()) return;
    setStatus('loading');
    setError('');
    try {
      setSales(await checkoutApi.lookupInvoice(invoice.trim()));
      setPicked({});
    } catch (err) {
      setError(err instanceof ApiError ? err.describe() : 'Could not search invoices. Try again.');
    } finally {
      setStatus('idle');
    }
  };

  const add = () => {
    const items: CartItem[] = [];
    for (const sale of sales ?? []) {
      for (const line of sale.lines ?? []) {
        const choice = picked[`${sale.id}:${line.lineNo}`];
        if (!choice?.qty) continue;
        const share = (q: number) => roundMoney((line.netTotal * q) / line.qty);
        const refund = roundMoney(share(line.returnedQty + choice.qty) - share(line.returnedQty));
        items.push({
          cartId: randomId(),
          name: `[RETURN] ${line.name}`,
          unitType: 'return',
          qty: choice.qty,
          price: roundMoney(refund / choice.qty),
          batch: line.batch,
          saleId: sale.id,
          lineNo: line.lineNo,
          restock: choice.restock,
          refund,
          maxQty: remaining(line),
        });
      }
    }
    onAdd(items);
    onClose();
  };

  const count = Object.values<{ qty: number }>(picked).filter(p => p.qty > 0).length;

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      aria-labelledby="return-title"
      className="m-auto w-[min(36rem,calc(100vw-2rem))] max-h-[85dvh] overflow-y-auto overscroll-contain rounded-2xl border border-border bg-surface-elevated p-6 text-text backdrop:bg-[var(--color-overlay)]"
    >
      <h2 id="return-title" className="text-lg font-bold">Return items</h2>
      <form onSubmit={search} className="mt-4 flex items-end gap-2">
        <label className="flex-1 text-sm font-medium">
          Invoice number
          <input
            autoFocus
            name="invoice"
            autoComplete="off"
            value={invoice}
            onChange={e => setInvoice(e.target.value)}
            placeholder="INV-261229-00001"
            className="mt-1 w-full min-h-11 rounded-xl border border-border bg-surface px-3 font-mono"
          />
        </label>
        <button type="submit" disabled={status === 'loading'} className="btn btn-primary min-h-11">
          {status === 'loading' ? 'Searching…' : 'Find'}
        </button>
      </form>

      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      {sales?.length === 0 && <p className="mt-4 text-sm text-text-muted">No invoice has that number.</p>}

      {sales?.map(sale => (
        <fieldset key={sale.id} className="mt-4 space-y-2">
          <legend className="text-sm text-text-muted">{sale.date} · {sale.cust}</legend>
          {(sale.lines ?? []).filter(l => !l.isReturn).map(line => {
            const key = `${sale.id}:${line.lineNo}`;
            const left = remaining(line);
            const choice = picked[key] ?? { qty: 0, restock: false };
            const restockable = line.unitType !== 'legacy' && !!line.medicineId;
            return (
              <div key={key} className="rounded-xl border border-border p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 flex-1 break-words font-medium">
                    {line.name}
                    <span className="block text-xs font-normal text-text-muted">
                      {line.batch && `Batch ${line.batch} · `}
                      {left} of {line.qty} {line.unitType === 'loose' ? 'units' : 'packs'} returnable ·{' '}
                      {currencySymbol} {formatAmount(line.netTotal)} paid for {line.qty}
                    </span>
                  </span>
                  <label className="flex items-center gap-2 text-xs">
                    Return
                    <input
                      type="number"
                      inputMode="decimal"
                      min={0}
                      max={left}
                      step="1"
                      disabled={left <= 0}
                      value={choice.qty || ''}
                      onChange={e =>
                        setPicked(p => ({ ...p, [key]: { ...choice, qty: Math.min(left, Math.max(0, Number(e.target.value))) } }))
                      }
                      className="w-20 min-h-11 rounded-lg border border-border bg-surface px-2 text-right font-mono"
                    />
                  </label>
                </div>
                {choice.qty > 0 && (
                  <label className="mt-2 flex min-h-11 items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      disabled={!restockable}
                      checked={choice.restock}
                      onChange={e => setPicked(p => ({ ...p, [key]: { ...choice, restock: e.target.checked } }))}
                    />
                    {restockable
                      ? 'Checked and safe to sell again: put back in stock'
                      : 'Sold before batch tracking: cannot go back into stock automatically'}
                  </label>
                )}
              </div>
            );
          })}
        </fieldset>
      ))}

      <div className="mt-6 flex justify-end gap-2">
        <button type="button" onClick={() => dialog.current?.close()} className="btn btn-secondary min-h-11">Cancel</button>
        <button type="button" onClick={add} disabled={count === 0} className="btn btn-primary min-h-11">Add to bill</button>
      </div>
    </dialog>
  );
};
