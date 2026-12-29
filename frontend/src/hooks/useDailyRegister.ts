// The cash register of one business date. Edits are debounced and saved in
// order, each carrying the version it was based on, so a save can never
// overwrite another date or another user's newer figures.
import { getTodayISODate } from '../utils/dateUtils';
import React, { useCallback, useRef, useState } from 'react';
import { ApiError, dailyRegisterApi } from '../lib/api';
import type { DailyRegister } from '../types';

export function useDailyRegister(initial: DailyRegister, onError: (message: string, err: unknown) => void) {
  const [value, setValue] = useState<DailyRegister>(initial);
  const current = useRef(initial);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const wanted = useRef<string | undefined>(undefined);

  const apply = useCallback((next: DailyRegister) => {
    current.current = next;
    setValue(next);
  }, []);

  const save = useCallback(
    (register: DailyRegister) => {
      queue.current = queue.current.then(async () => {
        const isShown = () => current.current.date === register.date;
        // An earlier save in the queue may have advanced the version.
        const version = isShown() ? current.current.version : register.version;
        try {
          const saved = await dailyRegisterApi.put({ ...register, version });
          if (!isShown()) return;
          apply(timer.current ? { ...current.current, version: saved.version } : saved);
        } catch (err) {
          onError(err instanceof ApiError ? err.describe() : 'The register could not be saved.', err);
          if (isShown()) await dailyRegisterApi.get(register.date).then(apply).catch(() => {});
        }
      });
    },
    [apply, onError]
  );

  const flush = useCallback(() => {
    if (!timer.current) return;
    clearTimeout(timer.current);
    timer.current = null;
    save(current.current);
  }, [save]);

  const update = useCallback<React.Dispatch<React.SetStateAction<DailyRegister>>>(
    action => {
      const next = typeof action === 'function' ? action(current.current) : action;
      // Never write one date's figures while another date is loaded.
      if (next === current.current || next.date !== current.current.date) return;
      apply(next);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        timer.current = null;
        save(current.current);
      }, 500);
    },
    [apply, save]
  );

  /** Shows a server copy unless the user has unsaved edits for that date. */
  const receive = useCallback(
    (register: DailyRegister) => {
      if (!timer.current) apply(register);
    },
    [apply]
  );

  /** Loads a date (today when omitted), saving pending edits first. */
  const load = useCallback(
    async (date?: string) => {
      flush();
      wanted.current = date;
      await queue.current;
      try {
        const register = await dailyRegisterApi.get(date ?? getTodayISODate());
        if (wanted.current === date) apply(register);
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 403)) {
          onError('The register for this date could not be loaded; nothing can be changed until it is.', err);
        }
      }
    },
    [apply, flush, onError]
  );

  const reload = useCallback(() => load(current.current.date), [load]);

  return [value, update, receive, load, reload] as const;
}
