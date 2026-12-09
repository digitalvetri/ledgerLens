'use client';
import * as React from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';

type Theme = 'light' | 'dark' | 'system';

export function applyTheme(t: Theme) {
  const el = document.documentElement;
  if (t === 'system') delete el.dataset.theme;
  else el.dataset.theme = t;
  document.cookie = `ll_theme=${t}; path=/; max-age=31536000; samesite=lax`;
}

/** Light / dark / system, persisted per user (cookie for first paint + user.theme in DB). */
export function ThemeToggle({ initial = 'system' }: { initial?: string }) {
  const [t, setT] = React.useState<Theme>((initial as Theme) ?? 'system');
  const next: Record<Theme, Theme> = { system: 'light', light: 'dark', dark: 'system' };
  const Icon = t === 'light' ? Sun : t === 'dark' ? Moon : Monitor;
  return (
    <button
      type="button"
      aria-label={`Theme: ${t}. Switch to ${next[t]}`}
      title={`Theme: ${t}`}
      className="grid size-10 place-items-center rounded-full bg-surface-2 text-text-2 transition hover:bg-line hover:text-text"
      onClick={() => {
        const n = next[t];
        setT(n);
        applyTheme(n);
        void fetch('/api/me/theme', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ theme: n }) });
      }}
    >
      <Icon size={18} strokeWidth={1.5} />
    </button>
  );
}
