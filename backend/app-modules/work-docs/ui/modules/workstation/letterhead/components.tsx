import { companyFromLetterhead, letterheadLines, type Letterhead } from './api';

/**
 * The firm letterhead as the statutory documents print it: logo, the firm's name, then its lines, ruled off.
 * The server's PDF / .docx draw the same lines (server/letterhead/service.ts).
 */
export function FirmLetterheadBlock({ lh, align = 'center' }: { lh: Letterhead; align?: 'left' | 'center' | 'right' }) {
  const c = companyFromLetterhead(lh);
  const lines = letterheadLines(c);
  return (
    <div className="qdoc-company-header" style={{ textAlign: align }} data-letterhead="firm">
      {/* eslint-disable-next-line @next/next/no-img-element -- the letterhead logo is printed on paper */}
      {lh.logo_url ? <img src={lh.logo_url} alt="" className="qdoc-logo" style={{ display: 'inline-block' }} /> : null}
      {c.name ? <div className="qdoc-company-header-name">{c.name}</div> : null}
      {lines.map((l, i) => <div key={i} className="qdoc-muted">{l}</div>)}
    </div>
  );
}

/**
 * "Letterhead: On / Off" — the switch each builder shows. Off = plain paper: no letterhead block, the page keeps
 * its top margin. Saved with the document.
 */
export function LetterheadSwitch({ on, onChange, disabled }: { on: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1" data-testid="letterhead-switch">
      <span className="text-13 text-neutral-700">Letterhead</span>
      <div className="inline-flex rounded-lg border border-neutral-200 bg-white p-0.5" role="group" aria-label="Letterhead">
        {([['On', true], ['Off', false]] as const).map(([label, v]) => (
          <button
            key={label}
            type="button"
            disabled={disabled}
            aria-pressed={on === v}
            onClick={() => onChange(v)}
            className={`h-7 px-3 text-12 font-medium rounded-md disabled:opacity-50 ${on === v ? 'bg-primary text-white' : 'text-neutral-600 hover:bg-neutral-50'}`}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
