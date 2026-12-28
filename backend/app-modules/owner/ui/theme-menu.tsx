'use client';
import * as React from 'react';
import { DropdownMenu as M } from 'radix-ui';
import { Check, Monitor, Moon, Sun } from 'lucide-react';
import { applyTheme } from '../../shared/ui/shell/theme-toggle';

const THEMES = [
  { key: 'light', label: 'Light', icon: Sun },
  { key: 'dark', label: 'Dark', icon: Moon },
  { key: 'system', label: 'Same as device', icon: Monitor },
] as const;
type Theme = (typeof THEMES)[number]['key'];

/** User login · top bar: the screen's colours, chosen by name and kept for this user. */
export function ThemeMenu({ initial }: { initial?: string }) {
  const [theme, setTheme] = React.useState<Theme>(THEMES.find((t) => t.key === initial)?.key ?? 'system');
  // What the page is drawn in now (its cookie), not the sign-in's copy, which can be older than the last choice.
  React.useEffect(() => {
    const now = document.documentElement.dataset.theme;
    setTheme(now === 'light' || now === 'dark' ? now : 'system');
  }, []);
  const Icon = THEMES.find((t) => t.key === theme)!.icon;
  const pick = (v: string) => {
    const t = v as Theme;
    setTheme(t);
    applyTheme(t);
    void fetch('/api/me/theme', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ theme: t }) }).catch(() => {});
  };
  return (
    <M.Root>
      <M.Trigger aria-label="Theme" title="Theme" className="grid size-10 shrink-0 place-items-center rounded-full bg-surface-2 text-text-2 outline-none transition hover:bg-line hover:text-text focus-visible:ring-2 focus-visible:ring-gold">
        <Icon size={18} strokeWidth={1.5} aria-hidden />
      </M.Trigger>
      <M.Portal>
        <M.Content align="end" sideOffset={6} className="ll-pop z-50 min-w-52 rounded-[var(--radius)] border border-line bg-surface p-1.5 shadow-[var(--shadow-overlay)]">
          <div className="px-3 py-2 text-sm font-medium text-text">Theme</div>
          <M.Separator className="my-1 h-px bg-line" />
          <M.RadioGroup value={theme} onValueChange={pick}>
            {THEMES.map((t) => (
              <M.RadioItem key={t.key} value={t.key} className="flex h-10 cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-3 text-sm text-text outline-none data-[highlighted]:bg-surface-2">
                <t.icon size={16} strokeWidth={1.5} aria-hidden />
                <span className="flex-1">{t.label}</span>
                <M.ItemIndicator><Check size={16} aria-hidden /></M.ItemIndicator>
              </M.RadioItem>
            ))}
          </M.RadioGroup>
        </M.Content>
      </M.Portal>
    </M.Root>
  );
}
