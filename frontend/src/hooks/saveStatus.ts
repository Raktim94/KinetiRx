// One app-wide "is my data saved?" signal for the optimistic list editors.
import { useSyncExternalStore } from 'react';

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'failed';
let pending = 0;
let status: SaveStatus = 'idle';
const listeners = new Set<() => void>();
const set = (next: SaveStatus) => {
  status = next;
  listeners.forEach(listener => listener());
};

export function trackSave<T>(work: Promise<T>): Promise<T> {
  pending++;
  set('saving');
  return work.then(
    value => {
      if (--pending === 0 && status !== 'failed') set('saved');
      return value;
    },
    err => {
      pending--;
      set('failed');
      throw err;
    }
  );
}

export const useSaveStatus = () =>
  useSyncExternalStore(
    listener => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => status
  );
