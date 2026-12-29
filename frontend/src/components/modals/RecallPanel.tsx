import React, { useState } from 'react';
import { ApiError, recallApi } from '../../lib/api';
import { DispensedLine, Medicine } from '../../types';

/** Block a batch from sale and list who already received it. */
export const RecallPanel: React.FC<{ medicine: Medicine; onDone: () => void }> = ({ medicine, onDone }) => {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [lines, setLines] = useState<DispensedLine[] | null>(null);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(err instanceof ApiError ? err.describe() : 'The server did not answer. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Batch recall" className="space-y-2 rounded-2xl border border-danger/40 p-3">
      <h4 className="font-bold text-sm">Batch recall</h4>
      {medicine.recalled ? (
        <p className="text-danger font-medium break-words">Recalled: {medicine.recallReason || 'no reason recorded'}</p>
      ) : (
        <label className="block font-medium text-text-muted">
          Reason
          <input
            value={reason}
            onChange={e => setReason(e.target.value)}
            className="mt-1 w-full min-h-11 px-2.5 bg-surface border border-border rounded-xl text-text"
          />
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy || (!medicine.recalled && !reason.trim())}
          className={`btn min-h-11 ${medicine.recalled ? 'btn-secondary' : 'btn-danger'}`}
          onClick={() =>
            run(async () => {
              await recallApi.set(medicine.id, !medicine.recalled, medicine.recalled ? '' : reason.trim());
              onDone();
            })
          }
        >
          {medicine.recalled ? 'Lift recall' : 'Recall this batch'}
        </button>
        <button
          type="button"
          disabled={busy}
          className="btn btn-secondary min-h-11"
          onClick={() => run(async () => setLines(await recallApi.dispensed(medicine.id)))}
        >
          Who received it
        </button>
      </div>
      {error && <p role="alert" className="text-danger">{error}</p>}
      {lines && (
        <ul className="space-y-1 max-h-40 overflow-y-auto" aria-live="polite">
          {lines.length === 0 && <li className="text-text-muted">No recorded sales of this item.</li>}
          {lines.map((l, i) => (
            <li key={i} className="break-words">
              {l.date} · {l.invoiceNo} · {l.customer || 'Unnamed'} {l.phone} · {l.qty - l.returnedQty} {l.unitType}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};
