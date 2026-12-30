import React, { useState } from 'react';

/**
 * Renders long lists a page at a time: thousands of table rows made every
 * keystroke at the counter take seconds. Totals and exports use all rows.
 */
export function useRowLimit<T>(rows: T[], step = 100) {
  const [limit, setLimit] = useState(step);
  const hidden = Math.max(0, rows.length - limit);
  return { shown: hidden ? rows.slice(0, limit) : rows, hidden, showMore: () => setLimit(limit + step) };
}

export const MoreRows: React.FC<{ hidden: number; onMore: () => void }> = ({ hidden, onMore }) =>
  hidden ? (
    <div className="p-3 text-center">
      <button type="button" className="btn btn-secondary min-h-11" onClick={onMore}>
        Show more ({hidden.toLocaleString()} not shown)
      </button>
    </div>
  ) : null;
