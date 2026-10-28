/** WhatsApp JID helpers. Never guess a phone number from a privacy id (@lid). */

export function isGroupJid(jid: string | null | undefined): boolean {
  return typeof jid === 'string' && jid.endsWith('@g.us');
}

/** "919876543210:12@s.whatsapp.net" → "+919876543210". @lid and anything else → null. */
export function senderPhoneFromJid(jid: string | null | undefined): string | null {
  if (!jid) return null;
  const m = /^(\d{8,15})(?::\d+)?@s\.whatsapp\.net$/.exec(jid.trim());
  return m ? `+${m[1]}` : null;
}

export function waMeLink(phone: string): string {
  return `https://wa.me/${phone.replace(/\D/g, '')}`;
}
