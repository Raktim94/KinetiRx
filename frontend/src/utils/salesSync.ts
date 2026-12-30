type Row = { id: string; createdAt?: string };

// A sale that started just before the newest one can commit after it.
const OVERLAP_MS = 5 * 60_000;

/** The timestamp to ask from, or null when everything must be loaded. Rows are newest first. */
export function syncFrom(rows: Row[]): string | null {
  const newest = Date.parse(rows[0]?.createdAt ?? '');
  return Number.isNaN(newest) ? null : new Date(newest - OVERLAP_MS).toISOString();
}

/** Puts new rows on top. null means the server and this till disagree: reload. */
export function mergeNew<T extends Row>(have: T[], fresh: T[], total: number): T[] | null {
  const ids = new Set(fresh.map(r => r.id));
  const merged = [...fresh, ...have.filter(r => !ids.has(r.id))];
  return merged.length === total ? merged : null;
}
