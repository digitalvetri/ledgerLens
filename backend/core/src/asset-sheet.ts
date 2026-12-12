/**
 * A fixed asset register kept as a spreadsheet, read straight from its own columns: no AI, nothing guessed. It is read
 * this way only when the sheet names the asset, its cost and at least one of life / accumulated depreciation /
 * depreciation; any other layout returns null and is read as before.
 */
import type { FactsRaw } from './doc-facts';

type Asset = FactsRaw<'assets'>['assets'][number];

const COLUMNS: [keyof Asset | 'life_years', RegExp][] = [
  ['life_months', /^(useful )?life.*month/],
  ['life_years', /^(useful )?life.*(year|yr)/],
  ['acc_dep', /^acc(umulated)?\.? ?dep/],
  ['block', /^(asset )?(block|class|category|group)\b/],
  ['name', /^(asset )?(description|name|particulars?)\b|^asset$/],
  ['acquired', /^(put to use|date put to use|purchase date|date of (purchase|acquisition)|acquired|acquisition date|capitali[sz]ed)/],
  ['cost', /^(original |gross |purchase )?cost\b|^gross block/],
  ['opening', /^opening\b/],
  ['additions', /^additions?\b/],
  ['deletions', /^(deletions?|disposals?)\b/],
  ['rate', /^(dep(reciation)?\.? )?rate\b/],
  ['depreciation', /^dep(reciation)?\b(?!.*(method|rate))/],
  ['closing', /^(closing|wdv|net block)\b/],
  ['status', /^(status|remarks?)\b/],
];
const clean = (v: unknown) => String(v ?? '').trim();
const words = (v: unknown) => clean(v).toLowerCase().replace(/[()_]/g, ' ').replace(/\s+/g, ' ').trim();
const DATE = /\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{4}-\d{2}-\d{2}/;

export function parseAssetSheet(sheets: { name: string; rows: unknown[][] }[]): FactsRaw<'assets'> | null {
  for (const s of sheets) {
    for (const [h, head] of s.rows.entries()) {
      const at = new Map<string, number>();
      for (const [i, cell] of head.entries()) {
        const hit = COLUMNS.find(([k, re]) => !at.has(k) && re.test(words(cell)));
        if (hit) at.set(hit[0], i);
      }
      if (!at.has('name') || !at.has('cost') || !(at.has('life_months') || at.has('life_years') || at.has('acc_dep') || at.has('depreciation'))) continue;
      const get = (r: unknown[], k: string) => (at.has(k) ? clean(r[at.get(k)!]) : '');
      const assets: Asset[] = [];
      for (const r of s.rows.slice(h + 1)) {
        const name = get(r, 'name');
        if (!name || !get(r, 'cost') || /^(grand |sub ?-?)?total\b/i.test(name)) continue;
        const years = Number(get(r, 'life_years'));
        assets.push({
          name, acquired: get(r, 'acquired'), cost: get(r, 'cost'), opening: get(r, 'opening'), additions: get(r, 'additions'), deletions: get(r, 'deletions'),
          rate: get(r, 'rate'), depreciation: get(r, 'depreciation'), closing: get(r, 'closing'), block: get(r, 'block'),
          life_months: get(r, 'life_months') || (years > 0 ? String(Math.round(years * 12)) : ''), acc_dep: get(r, 'acc_dep'), status: get(r, 'status'),
        });
      }
      if (!assets.length) continue;
      const notes = s.rows.slice(0, h).map((r) => r.map(clean).filter(Boolean).join(' ')).filter(Boolean).join(' · ');
      const method = /\bwdv\b|written[- ]down/i.test(notes) ? 'WDV' : /\bslm\b|straight[- ]line/i.test(notes) ? 'SLM' : '';
      // The date the figures are made up to: in the accumulated-depreciation heading, else "as on …" above the table.
      const asOf = clean(head[at.get('acc_dep') ?? -1]).match(DATE)?.[0] ?? notes.match(new RegExp(`as (?:on|at|of)\\s+(${DATE.source})`, 'i'))?.[1] ?? '';
      return { as_of: asOf, period_from: '', assets, method, method_note: notes, disposals: [] };
    }
  }
  return null;
}
