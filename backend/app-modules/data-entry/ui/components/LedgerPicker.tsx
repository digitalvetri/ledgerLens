import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Plus, Search } from 'lucide-react';
import type { BookkeepingGroup, BookkeepingLedger } from '../lib/bookkeeping';

/**
 * A searchable ledger picker: type to filter, ledgers listed under their kind (Expenses, Suppliers, Customers…),
 * arrow keys + Enter to choose, Esc to close. Replaces a long native <select>, which is hard to scan and easy to
 * mis-pick from (and renders poorly in dark mode).
 */
const KIND_ORDER = ['Expenses', 'Suppliers', 'Customers', 'Income', 'Purchases & sales', 'Bank & cash', 'Taxes', 'Other'] as const;
type Kind = (typeof KIND_ORDER)[number];

function kindOf(primary: string, nature: BookkeepingGroup['nature'] | undefined): Kind {
  const p = primary.toLowerCase();
  if (p === 'sundry creditors') return 'Suppliers';
  if (p === 'sundry debtors') return 'Customers';
  if (p === 'bank accounts' || p === 'cash-in-hand' || p === 'bank od a/c') return 'Bank & cash';
  if (p === 'duties & taxes') return 'Taxes';
  if (p === 'purchase accounts' || p === 'sales accounts') return 'Purchases & sales';
  if (nature === 'expenses') return 'Expenses';
  if (nature === 'income') return 'Income';
  return 'Other';
}

export function LedgerPicker({ ledgers, groups, value, onChange, onCreate, placeholder = 'Search ledger…', testId }: {
  ledgers: BookkeepingLedger[];
  groups: BookkeepingGroup[];
  value: string;
  onChange: (id: string) => void;
  /** Shows "+ New ledger" at the bottom of the list; called with whatever was typed in the search box. */
  onCreate?: (typed: string) => void;
  placeholder?: string;
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);

  // Each ledger with its group's primary ancestor → a plain-language kind.
  const rows = useMemo(() => {
    const byId = new Map(groups.map((g) => [g.id, g]));
    const primaryOf = (gid: string) => {
      let g = byId.get(gid);
      for (let i = 0; g && g.parent_group_id && i < 20; i++) g = byId.get(g.parent_group_id) ?? g;
      return g;
    };
    return ledgers
      .map((l) => {
        const own = byId.get(l.group_id);
        const top = primaryOf(l.group_id);
        return { id: l.id, name: l.name, group: own?.name ?? '', kind: kindOf(top?.name ?? '', top?.nature) };
      })
      .sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.name.localeCompare(b.name));
  }, [ledgers, groups]);

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return t ? rows.filter((r) => r.name.toLowerCase().includes(t) || r.group.toLowerCase().includes(t)) : rows;
  }, [rows, q]);
  const selected = rows.find((r) => r.id === value);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  useEffect(() => setHi(0), [q]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-i="${hi}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [hi]);

  const choose = (id: string) => { onChange(id); setOpen(false); setQ(''); };
  const openList = () => { setOpen(true); setTimeout(() => input.current?.focus(), 0); };

  return (
    <div ref={box} className="relative" data-testid={testId}>
      <button
        type="button"
        onClick={() => (open ? setOpen(false) : openList())}
        onKeyDown={(e) => { if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openList(); } }}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="h-9 w-full px-2 text-13 border border-neutral-300 rounded bg-white focus:outline-none focus:border-gold flex items-center justify-between gap-2 text-left"
      >
        <span className={`truncate ${selected ? 'text-neutral-900' : 'text-neutral-400'}`}>
          {selected ? selected.name : 'Select ledger…'}
          {selected ? <span className="ml-1.5 text-11 text-neutral-500">{selected.group}</span> : null}
        </span>
        <ChevronDown size={14} className="shrink-0 text-neutral-500" />
      </button>
      {open ? (
        <div className="absolute z-40 mt-1 w-full min-w-[280px] rounded border border-neutral-300 bg-white shadow-lg">
          <div className="relative border-b border-neutral-200 p-1.5">
            <Search size={13} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-neutral-400" />
            <input
              ref={input}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(shown.length - 1, h + 1)); }
                else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
                else if (e.key === 'Enter') { e.preventDefault(); if (shown[hi]) choose(shown[hi].id); }
                else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); }
              }}
              placeholder={placeholder}
              className="h-8 w-full rounded border border-neutral-200 bg-white pl-7 pr-2 text-13 focus:outline-none focus:border-gold"
              aria-label="Search ledgers"
            />
          </div>
          <ul ref={list} role="listbox" className="max-h-72 overflow-y-auto py-1">
            {shown.length === 0 ? (
              <li className="px-3 py-2 text-12 text-neutral-500">No ledger matches “{q.trim()}”{onCreate ? '.' : '. Add it under Masters → Ledgers.'}</li>
            ) : (
              shown.map((r, i) => (
                <li key={r.id}>
                  {i === 0 || shown[i - 1]!.kind !== r.kind ? (
                    <div className="px-3 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-neutral-500">{r.kind}</div>
                  ) : null}
                  <button
                    type="button"
                    role="option"
                    aria-selected={r.id === value}
                    data-i={i}
                    onMouseEnter={() => setHi(i)}
                    onClick={() => choose(r.id)}
                    className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-13 ${i === hi ? 'bg-neutral-100' : ''}`}
                  >
                    <span className="truncate text-neutral-900">{r.name}</span>
                    <span className="flex shrink-0 items-center gap-1.5 text-11 text-neutral-500">
                      {r.group}
                      {r.id === value ? <Check size={13} className="text-gold" /> : null}
                    </span>
                  </button>
                </li>
              ))
            )}
          </ul>
          {onCreate ? (
            <button
              type="button"
              onClick={() => { const typed = q.trim(); setOpen(false); setQ(''); onCreate(typed); }}
              className="flex w-full items-center gap-1.5 border-t border-neutral-200 px-3 py-2 text-left text-13 font-medium text-gold hover:bg-neutral-100"
              data-testid="ledger-picker-new"
            >
              <Plus size={14} strokeWidth={2} /> New ledger{q.trim() ? ` “${q.trim()}”` : ''}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
