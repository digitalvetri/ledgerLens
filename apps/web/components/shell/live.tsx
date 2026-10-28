'use client';
import * as React from 'react';
import type { LiveEvent } from '@ledgerlens/server/redis';

/** One EventSource per tab; events are re-dispatched on window as `ll:live`. */
export function LiveConnection() {
  React.useEffect(() => {
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout>;
    const open = () => {
      es = new EventSource('/api/live');
      es.onmessage = (m) => {
        try {
          window.dispatchEvent(new CustomEvent<LiveEvent>('ll:live', { detail: JSON.parse(m.data) }));
        } catch {
          // ignore malformed events
        }
      };
      es.onerror = () => {
        es?.close();
        retry = setTimeout(open, 3000);
      };
    };
    open();
    return () => {
      clearTimeout(retry);
      es?.close();
    };
  }, []);
  return null;
}

export function useLive(handler: (e: LiveEvent) => void) {
  const ref = React.useRef(handler);
  ref.current = handler;
  React.useEffect(() => {
    const h = (e: Event) => ref.current((e as CustomEvent<LiveEvent>).detail);
    window.addEventListener('ll:live', h);
    return () => window.removeEventListener('ll:live', h);
  }, []);
}

export function useOnline() {
  const [online, set] = React.useState(true);
  React.useEffect(() => {
    set(navigator.onLine);
    const on = () => set(true);
    const off = () => set(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}
