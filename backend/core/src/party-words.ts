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

/** What someone (or a place given to) is to the sender; alone it names nobody ("Amma Stores" is still a shop). */
const RELATIONS = new Set(['wife', 'husband', 'son', 'daughter', 'kid', 'kids', 'child', 'children', 'family', 'mother', 'father', 'mom', 'mum', 'dad', 'amma', 'appa', 'parents', 'brother', 'sister', 'friend', 'friends', 'partner', 'partners', 'uncle', 'aunty', 'aunt', 'my', 'temple', 'kovil', 'church', 'mosque', 'masjid', 'trust']);

/** The person's name without the role words ("Plumber Shanmugam" → "Shanmugam"); null when only roles are left. */
export function withoutRoles(name: string | null | undefined): string | null {
  if (!name) return null;
  const kept = name.split(/\s+/).filter((w) => w && !ROLE_WORDS.has(w.toLowerCase().replace(/[^a-z]/g, '')));
  // "gave to mom": who they are to the sender, never the name printed on the payment.
  return kept.length && !kept.every((w) => RELATIONS.has(w.toLowerCase().replace(/[^a-z]/g, ''))) ? kept.join(' ') : null;
}

/** The role words a name carries ("Plumber Shanmugam" → "plumber"), or null. */
export function rolesOf(name: string | null | undefined): string | null {
  if (!name) return null;
  const r = name.split(/\s+/).map((w) => w.toLowerCase().replace(/[^a-z]/g, '')).filter((w) => ROLE_WORDS.has(w));
  return r.length ? r.join(' ') : null;
}

/** Trades whose pay for work done is labour (a driver's or an agent's is hire or commission, so not here). */
export const TRADE_WORK_WORDS = new Set(['plumber', 'electrician', 'carpenter', 'mason', 'painter', 'labour', 'labor', 'labourer', 'labourers', 'labors', 'worker', 'workers', 'helper', 'welder', 'fitter', 'coolie']);

/** Cities and states: alone in a message with no "paid" / "received" they say where, not who. */
const PLACES = new Set([
  'bangalore', 'bengaluru', 'chennai', 'madras', 'coimbatore', 'kovai', 'madurai', 'trichy', 'tiruchirappalli', 'tirupur', 'tiruppur', 'erode', 'hosur', 'pondicherry', 'puducherry', 'kochi', 'cochin', 'palakkad',
  'kozhikode', 'calicut', 'trivandrum', 'thiruvananthapuram', 'mysore', 'mysuru', 'mangalore', 'hyderabad', 'secunderabad', 'vijayawada', 'visakhapatnam', 'vizag', 'mumbai', 'bombay', 'pune', 'nagpur', 'delhi',
  'new delhi', 'noida', 'gurgaon', 'gurugram', 'kolkata', 'calcutta', 'ahmedabad', 'surat', 'rajkot', 'jaipur', 'lucknow', 'kanpur', 'indore', 'bhopal', 'ludhiana', 'chandigarh', 'goa',
  'tamil nadu', 'tamilnadu', 'kerala', 'karnataka', 'andhra', 'andhra pradesh', 'telangana', 'maharashtra', 'gujarat', 'rajasthan', 'punjab', 'haryana',
]);
export const isPlace = (name: string | null | undefined): boolean => PLACES.has((name ?? '').toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim());
