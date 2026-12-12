import type { ToolDefinition } from './registry';

/**
 * The ~40px tinted square at the top-left of every card and workspace.
 * The source's five tints map onto Capnero tokens (light and dark theme):
 * green → ok, blue → info, indigo → brand, amber → warn, rose → bad.
 */
const TINTS: Record<ToolDefinition['badge']['tint'], { bg: string; fg: string }> = {
  green:  { bg: 'var(--ok-tint)', fg: 'var(--ok)' },
  blue:   { bg: 'var(--info-tint)', fg: 'var(--info)' },
  indigo: { bg: 'var(--gold-tint)', fg: 'var(--gold)' },
  amber:  { bg: 'var(--warn-tint)', fg: 'var(--warn)' },
  rose:   { bg: 'var(--bad-tint)', fg: 'var(--bad)' },
};

export function ToolBadge({ badge, size = 40 }: { badge: ToolDefinition['badge']; size?: number }) {
  const tint = TINTS[badge.tint];
  const Icon = badge.icon;
  return (
    <span
      className="inline-flex items-center justify-center shrink-0 rounded font-mono font-semibold uppercase select-none"
      style={{ width: size, height: size, background: tint.bg, color: tint.fg, fontSize: 9, letterSpacing: '0.02em', lineHeight: 1.2, textAlign: 'center' }}
      aria-hidden
    >
      {Icon ? <Icon size={18} strokeWidth={1.75} /> : badge.text?.includes('→') ? <span>{badge.text.split('→')[0]}<br />→{badge.text.split('→')[1]}</span> : badge.text}
    </span>
  );
}
