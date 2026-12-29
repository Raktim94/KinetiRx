import React, { useEffect, useRef, useState } from 'react';
import { ApiError, dueApi } from '../../lib/api';
import { PatientRecord } from '../../types';
import { formatAmount } from '../../utils/region';
import { getTodayISODate } from '../../utils/dateUtils';
import { randomId } from '../../utils/random';

interface Props {
  account: PatientRecord;
  currencySymbol: string;
  onClose: () => void;
  onCollected: (message: string) => void;
}

export const CollectDueModal: React.FC<Props> = ({ account, currencySymbol, onClose, onCollected }) => {
  const dialog = useRef<HTMLDialogElement>(null);
  // One key per intent: retrying after a lost response cannot collect twice.
  const attempt = useRef({ fingerprint: '', key: '' });
  const [amount, setAmount] = useState(formatAmount(account.totalDue));
  const [method, setMethod] = useState('cash');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => dialog.current?.showModal(), []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = Number(amount);
    if (!(value > 0) || value > account.totalDue) {
      setError(`Enter more than zero and no more than ${currencySymbol} ${formatAmount(account.totalDue)}.`);
      return;
    }
    const fingerprint = `${value}:${method}`;
    if (attempt.current.fingerprint !== fingerprint) attempt.current = { fingerprint, key: randomId() };
    setSaving(true);
    setError('');
    try {
      const result = await dueApi.collect(account.id, {
        idempotencyKey: attempt.current.key,
        amount: value,
        method,
        label: '',
        date: getTodayISODate(),
      });
      onCollected(
        `Collected ${currencySymbol} ${formatAmount(result.collected)} from ${account.name}. Balance ${currencySymbol} ${formatAmount(result.balance)}.`
      );
      onClose();
    } catch (err) {
      const unknown = !(err instanceof ApiError) || err.status === 0 || err.status >= 500;
      setError(unknown ? 'Not confirmed. Press Collect again: it cannot be recorded twice.' : (err as ApiError).describe());
    } finally {
      setSaving(false);
    }
  };

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      aria-labelledby="collect-title"
      className="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-2xl border border-border bg-surface-elevated p-6 text-text backdrop:bg-[var(--color-overlay)]"
    >
      <form onSubmit={submit} className="space-y-4">
        <h2 id="collect-title" className="text-lg font-bold break-words">Collect from {account.name}</h2>
        <p className="text-sm text-text-muted">
          Outstanding {currencySymbol} {formatAmount(account.totalDue)}
        </p>
        <label className="block text-sm font-medium">
          Amount
          <input
            autoFocus
            type="number"
            inputMode="decimal"
            step="any"
            min="0"
            name="amount"
            value={amount}
            onChange={e => setAmount(e.target.value)}
            className="mt-1 w-full min-h-11 rounded-xl border border-border bg-surface px-3 font-mono"
          />
        </label>
        <label className="block text-sm font-medium">
          Paid by
          <select
            value={method}
            onChange={e => setMethod(e.target.value)}
            className="mt-1 w-full min-h-11 rounded-xl border border-border bg-surface px-3"
          >
            <option value="cash">Cash</option>
            <option value="upi">UPI / mobile wallet</option>
            <option value="card">Debit or credit card</option>
            <option value="bank">Bank transfer</option>
            <option value="other">Other</option>
          </select>
        </label>
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={() => dialog.current?.close()} className="btn btn-secondary min-h-11">Cancel</button>
          <button type="submit" disabled={saving} className="btn btn-primary min-h-11">{saving ? 'Saving…' : 'Collect'}</button>
        </div>
      </form>
    </dialog>
  );
};
