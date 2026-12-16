/**
 * The password a client writes with a locked file ("statement password 1234", "pw: RAVI0101", or the password alone).
 * Candidates only, the likeliest first: the file itself says which one is right. Never logged or stored from here.
 */
const KEY = /(?:pass\s*(?:word|code|wd)?|pwd|pswd|pw|pin)/;

export function passwordCandidates(caption: string | null | undefined): string[] {
  const text = String(caption ?? '').normalize('NFKC').replace(/[\u200B-\u200F\u2060\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
  if (!text) return [];
  const out: string[] = [];
  const add = (w: string | undefined) => {
    const v = (w ?? '').trim();
    for (const x of [v, v.replace(/^["'([<*]+|["')\]>*.,;!]+$/g, '')]) if (x.length >= 3 && x.length <= 40 && !out.includes(x)) out.push(x);
  };
  const said = new RegExp(`(?<![a-z])${KEY.source}(?![a-z])\\s*(?:for\\s+(?:the\\s+|this\\s+)?(?:pdf|file|statement)s?\\s*)?(?:is\\b|[:=\\-–]+)?\\s*(.+)$`, 'i').exec(text);
  if (said) {
    const after = said[1]!.split(' ');
    add(after[0]);
    if (after[1]) add(`${after[0]}${after[1]}`); // "RAVI 0101"
  }
  // Said the other way round ("1234 is the password"), or the password alone: words with a digit in them.
  const words = text.split(' ');
  if (words.length === 1 || said || new RegExp(`(?<![a-z])${KEY.source}(?![a-z])`, 'i').test(text)) for (const w of words) if (words.length === 1 || /\d/.test(w)) add(w);
  for (const w of words) if (/\d/.test(w) && w.length >= 4) add(w);
  // Phones capitalise the first letter; banks use all capitals or all small.
  for (const w of [...out]) if (/[a-z]/i.test(w)) { add(w.toUpperCase()); add(w.toLowerCase()); }
  return out.slice(0, 12);
}

/** Words that follow "password" without being one ("password protected file", "password will send later"). */
const NOT_ONE = new Set('a an the is are was be not no now new old same and or to of in on at for from as with my our your his her this that it its please pls plz kindly send sent sending give given giving share shared will shall can cannot cant need needed required protected locked lock unlock open opened opening wrong correct incorrect changed change reset forgot forgotten later soon tomorrow today asap file files pdf statement date dob birth pan name number mobile phone customer account bank same-as above below attached enclosed hai illa iruku enna kya ok yes'.split(' '));
const SAID = /(?<![a-z])(?:pas+\s?-?w[oa]?r?d|pass\s?code|passwd|pswd|pwd|pw)(?![a-z])/;
const FORWARD = new RegExp(`${SAID.source}(?<for>\\s*(?:for|of)\\s+(?:(?:the|this|all|my|our)\\s+)?(?:[a-z]+\\s+){0,3}?(?:pdf|file|statement)s?)?(?<sep>\\s+is\\s*[:=\\-–]*\\s*|\\s*[:=\\-–]+\\s*|\\s+)(?<value>\\S+)`, 'gid');
const BACKWARD = new RegExp(`(?<![^\\s])(?<value>\\S*\\d\\S*)\\s+(?:is|as)\\s+(?:(?:the|my|our)\\s+)?(?:(?:pdf|file|statement|bank)\\s+){0,2}${SAID.source}`, 'gid');
export const HIDDEN_PASSWORD = '••••';
const bare = (w: string) => w.replace(/^["'“‘([<*]+|["'”’)\]>*.,;!?]+$/g, '');

/** The ways one written password may be meant: as it is, all capitals, all small. */
const spellings = (ws: string[]) => [...new Set(ws.flatMap((w) => [w, bare(w), w.toUpperCase(), bare(w).toUpperCase(), w.toLowerCase(), bare(w).toLowerCase()]))].filter((w) => w.length >= 3 && w.length <= 40);

/**
 * Passwords a message plainly states ("password RAVI0101", "Password: 1234", "4455 is the password"), to keep for the
 * client's locked files, and the message with each one hidden. One list of likely spellings per password stated.
 * Stricter than passwordCandidates, which only tries words on the file they came with: an ordinary message must come
 * back unchanged.
 */
export function statedPasswords(message: string | null | undefined): { passwords: string[][]; masked: string } {
  const text = String(message ?? '');
  const found: { from: number; to: number; tries: string[] }[] = [];
  for (const m of text.matchAll(FORWARD)) {
    const [from, end] = m.indices!.groups!.value!;
    const raw = m.groups!.value!;
    const value = bare(raw);
    if (value.length < 3 && !/[a-z]/i.test(value)) continue;
    if (value.length > 40 || value.includes(HIDDEN_PASSWORD) || NOT_ONE.has(value.toLowerCase())) continue;
    // "RAVI 0101" at the end of the line: one password written in two parts.
    const rest = /^[a-z]{2,}$/i.test(value) ? /^[ \t]+(\d{2,8})[ \t]*[.,;!]?[ \t]*(?=\r?\n|$)/.exec(text.slice(end)) : null;
    const marked = /[:=\-–]|\bis\b/i.test(m.groups!.sep!);
    // Without a digit or a ":" / "is", only a word in capitals inside an ordinary sentence reads as a password.
    if (!/\d/.test(value) && !marked && !rest && !(value.length >= 4 && /^[^a-z]*$/.test(value) && /[a-z]{3}/.test(text))) continue;
    if (value.length < 3 && !rest) continue;
    found.push({ from, to: rest ? end + rest[0].length : end, tries: spellings(rest ? [value + rest[1]!, `${value} ${rest[1]!}`, value] : [raw, value]) });
  }
  for (const m of text.matchAll(BACKWARD)) {
    const [from, to] = m.indices!.groups!.value!;
    if (bare(m.groups!.value!).length >= 3 && !found.some((f) => from < f.to && to > f.from)) found.push({ from, to, tries: spellings([m.groups!.value!]) });
  }
  let masked = text;
  for (const f of [...found].sort((a, b) => b.from - a.from)) masked = masked.slice(0, f.from) + HIDDEN_PASSWORD + masked.slice(f.to);
  return { passwords: found.map((f) => f.tries).filter((t) => t.length), masked };
}

/** A WhatsApp message object with the passwords in its words hidden (the rest, needed to download the file, as it was). */
export function maskRawMessage<T>(raw: T, also: string[] = []): T {
  const words = (v: string) => also.reduce((t, w) => t.replaceAll(w, HIDDEN_PASSWORD), statedPasswords(v).masked);
  const walk = (v: unknown, key = ''): unknown => {
    if (typeof v === 'string') return key === 'caption' || key === 'conversation' || key === 'text' ? words(v) : v;
    if (Array.isArray(v)) return v.map((x) => walk(x));
    if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
    return v;
  };
  return walk(raw) as T;
}
