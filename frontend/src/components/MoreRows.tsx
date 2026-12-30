import React, { useState } from 'react';

/**
 * Renders long lists a page at a time: thousands of table rows made every
 * keystroke at the counter take seconds. Totals and exports use all rows.
 */
// The element type is left to the caller's list (an untyped list stays untyped).
export function useRowLimit<L extends any>(rows: L, step = 100) {
  const list = rows as any;
  const [limit, setLimit] = useState(step);
  const hidden = Math.max(0, list.length - limit);
  return { shown: (hidden ? list.slice(0, limit) : list) as L, hidden, showMore: () => setLimit(limit + step) };
}

export const MoreRows: React.FC<{ hidden: number; onMore: () => void }> = ({ hidden, onMore }) =>
  hidden ? (
    <div className="p-3 text-center">
      <button type="button" className="btn btn-secondary min-h-11" onClick={onMore}>
        Show more ({hidden.toLocaleString()} not shown)
      </button>
    </div>
  ) : null;
