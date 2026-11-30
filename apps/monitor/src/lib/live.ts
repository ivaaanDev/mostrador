// Datos en vivo: carga, se vuelve a cargar cuando Realtime avisa (solo despierta; los datos siempre se piden de nuevo),
// y consulta de respaldo cada cierto tiempo, al volver a la app y al recuperar internet.

import { useEffect, useEffectEvent, useState } from 'react';
import { SourceError, type MonitorSource } from '../data/source';
import type { LiveTable } from '../data/types';

export const READ_ERROR = 'No se pudo leer. Intenta de nuevo.';
export const OFFLINE_ERROR = 'Sin internet. Lo que ves puede estar desactualizado.';
export const errorText = (e: unknown): string => (e instanceof SourceError && e.kind === 'network' ? OFFLINE_ERROR : READ_ERROR);

export interface LiveState<T> { readonly data: T | null; readonly error: string | null; readonly loading: boolean }

export function useLive<T>(
  source: MonitorSource,
  load: () => Promise<T>,
  options: { readonly tables?: readonly LiveTable[]; readonly fallbackMs?: number; readonly key?: string } = {},
): LiveState<T> & { reload: () => void } {
  const { tables = [], fallbackMs = 30_000, key = '' } = options;
  const [state, setState] = useState<LiveState<T>>({ data: null, error: null, loading: true });
  const [tick, setTick] = useState(0);
  const run = useEffectEvent(async () => {
    try {
      const data = await load();
      setState({ data, error: null, loading: false });
    } catch (e) {
      setState((s) => ({ ...s, error: errorText(e), loading: false }));
    }
  });
  const tableKey = tables.join(',');

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wake = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void run(), 300); // varias filas seguidas = una sola consulta
    };
    void run();
    const off = tableKey ? source.subscribe(tableKey.split(',') as LiveTable[], wake) : () => undefined;
    const poll = setInterval(() => void run(), fallbackMs);
    const onVisible = () => { if (document.visibilityState === 'visible') void run(); };
    const onOnline = () => void run();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    return () => {
      clearTimeout(timer);
      clearInterval(poll);
      off();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
    };
  }, [source, tableKey, fallbackMs, key, tick]);

  return { ...state, reload: () => setTick((n) => n + 1) };
}

/** Hora actual, refrescada cada `ms`, para textos como «hace 5 min». */
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}
