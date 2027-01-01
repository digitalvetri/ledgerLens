/** AI cost by account, in US dollars: every file read, also those fetched from Kanakku (usage_counters keeps where they came from). */
export type AiCostMonth = { firmId: string; name: string; kind: 'user' | 'company'; period: string | null; files: number; total: number };
export type AiCostLine = { firmId: string; name: string; files: number; total: number };

const KEYS = ['files', 'total'] as const;
const empty = (firmId: string, name: string): AiCostLine => ({ firmId, name, files: 0, total: 0 });
const sum = (name: string, lines: AiCostLine[]) => lines.reduce((s, l) => { for (const k of KEYS) s[k] += l[k]; return s; }, empty('', name));

/** One month, or all months for ''. Every User login is listed; a Company only when it had a cost. */
export function aiCost(rows: AiCostMonth[], month: string) {
  const by = new Map<string, AiCostLine & { kind: AiCostMonth['kind'] }>();
  for (const r of rows) {
    const l = by.get(r.firmId) ?? { ...empty(r.firmId, r.name), kind: r.kind };
    by.set(r.firmId, l);
    if (month && r.period !== month) continue;
    l.files += r.files; l.total += r.total;
  }
  const sorted = [...by.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  const users = sorted.filter((l) => l.kind === 'user');
  const companies = sorted.filter((l) => l.kind === 'company' && l.total > 0);
  const [allUsers, allCompanies] = [sum('All Users', users), sum('All Companies', companies)];
  return { users, companies, allUsers, allCompanies, all: sum('Total', [allUsers, allCompanies]) };
}
