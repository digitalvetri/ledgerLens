/**
 * Words that name a person's trade or role ("plumber Shanmugam", "staff", "customer"), shared by the caption reader,
 * the text-message reader and the proof matcher. A role is kept apart from the name: "Plumber Shanmugam" is the
 * person Shanmugam (a plumber); a name that is only a role ("customer", "staff") names nobody in particular.
 * Rules only, general for any client: no names are built in.
 */
export const ROLE_WORDS = new Set([
  'plumber', 'electrician', 'carpenter', 'mason', 'painter', 'driver', 'contractor', 'subcontractor', 'labour', 'labor', 'labourer',
  'labourers', 'labors', 'worker', 'workers', 'helper', 'maid', 'watchman', 'security', 'tailor', 'mechanic', 'cook', 'cleaner',
  'gardener', 'welder', 'fitter', 'technician', 'staff', 'employee', 'employees', 'supplier', 'vendor', 'customer', 'client',
  'party', 'landlord', 'tenant', 'agent', 'broker', 'transporter', 'coolie', 'peon', 'office', 'boy', 'accountant', 'auditor',
]);

/** Roles that also say the money is staff money (a staff / salary advance is an advance to employees). */
export const STAFF_WORDS = new Set(['staff', 'employee', 'employees', 'salary', 'salaries', 'wages', 'worker', 'workers', 'labour', 'labor', 'labourer', 'labourers', 'peon']);

/** The person's name without the role words ("Plumber Shanmugam" → "Shanmugam"); null when only roles are left. */
export function withoutRoles(name: string | null | undefined): string | null {
  if (!name) return null;
  const kept = name.split(/\s+/).filter((w) => w && !ROLE_WORDS.has(w.toLowerCase().replace(/[^a-z]/g, '')));
  return kept.length ? kept.join(' ') : null;
}

/** The role words a name carries ("Plumber Shanmugam" → "plumber"), or null. */
export function rolesOf(name: string | null | undefined): string | null {
  if (!name) return null;
  const r = name.split(/\s+/).map((w) => w.toLowerCase().replace(/[^a-z]/g, '')).filter((w) => ROLE_WORDS.has(w));
  return r.length ? r.join(' ') : null;
}
