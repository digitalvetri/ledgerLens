'use client';
import * as React from 'react';

/**
 * One set of party names: the party ledgers (Sundry Debtors / Creditors) of the client's Data entry company, offered
 * as suggestions wherever a party is typed here. Typing any other name still works. Empty when the client has no
 * Data entry company.
 */
export function usePartyNames(clientId: string | null | undefined): string[] {
  const [names, setNames] = React.useState<string[]>([]);
  React.useEffect(() => {
    if (!clientId) return;
    let live = true;
    fetch(`/api/data-entry/clients/${clientId}/party-names`, { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { data?: { names?: string[] } } | null) => { if (live) setNames(j?.data?.names ?? []); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [clientId]);
  return names;
}

/** The suggestion list; give the party input `list={id}`. */
export function PartyNameList({ id, names }: { id: string; names: string[] }) {
  if (!names.length) return null;
  return (
    <datalist id={id}>
      {names.map((n) => <option key={n} value={n} />)}
    </datalist>
  );
}
