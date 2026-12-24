'use client';
import * as React from 'react';
import type { LiveEvent } from '@ledgerlens/server/redis';
import { useLive } from '../../shared/ui/shell/live';

/**
 * Keeps a User screen current without a reload: `load` runs when something they sent has been read or their books
 * changed, and when they come back to the tab (a message sent from the phone, a connection that slept).
 * `wants` narrows the events; `away` is how long the tab was left before it counts. Several at once are one refresh.
 */
export function useFresh(load: () => void, wants: (e: LiveEvent) => boolean = () => true, away = 5_000) {
  const ref = React.useRef({ load, wants });
  ref.current = { load, wants };
  const timer = React.useRef<ReturnType<typeof setTimeout>>(undefined);
  const soon = React.useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => ref.current.load(), 500);
  }, []);
  useLive((e) => { if (e.type !== 'usage' && e.type !== 'wa' && ref.current.wants(e)) soon(); });
  React.useEffect(() => {
    let left = 0;
    const seen = () => {
      if (document.visibilityState === 'hidden') left = Date.now();
      else if (left && Date.now() - left > away) soon();
    };
    document.addEventListener('visibilitychange', seen);
    return () => { document.removeEventListener('visibilitychange', seen); clearTimeout(timer.current); };
  }, [soon, away]);
}
