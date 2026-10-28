/** Export file naming (§11.1): safe for Windows/Excel, unique, sortable. */

const EMOJI = /\p{Extended_Pictographic}|\p{Emoji_Presentation}|\p{Regional_Indicator}|[\u{1F3FB}-\u{1F3FF}]|︎|️|‍|⃣/gu;
const FORBIDDEN = /[\\/:*?"<>|]/g;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/g;

export function sanitizeGroupName(name: string | null | undefined): string {
  let s = String(name ?? '')
    .normalize('NFC')
    .replace(EMOJI, ' ')
    .replace(FORBIDDEN, ' ')
    .replace(CONTROL, ' ')
    .replace(/[–—‒―]/g, ' ')
    .replace(/[\s-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  if (s.length > 60) s = s.slice(0, 60).replace(/[-.]+$/g, '');
  return s || 'group';
}

export function groupExportFileName(period: string, groupName: string, shortGroupId: string): string {
  return `${period}_${sanitizeGroupName(groupName)}_${shortGroupId}.xlsx`;
}

export function clientExportFileName(period: string, clientName: string, shortClientId: string, ext = 'xlsx'): string {
  return `${period}_${sanitizeGroupName(clientName)}_client-${shortClientId}.${ext}`;
}

export function zipFileName(period: string, firmSlug: string): string {
  return `${period}_${sanitizeGroupName(firmSlug)}_all-groups.zip`;
}
