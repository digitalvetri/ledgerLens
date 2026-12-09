/**
 * Realistic-looking demo pictures for presentations: a phone-sized UPI receipt (GPay / PhonePe / Paytm style) and a
 * printed shop bill. The data the demo reader uses is hidden inside the PNG (same trick as the mock extractor), so
 * the pictures look real while no AI key is needed.
 */
import sharp from 'sharp';
import { injectMockText } from '@ledgerlens/core/mockpng';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const STYLE = {
  gpay: { name: 'Google Pay', bar: '#1a73e8', accent: '#1a73e8' },
  phonepe: { name: 'PhonePe', bar: '#5f259f', accent: '#5f259f' },
  paytm: { name: 'Paytm', bar: '#00baf2', accent: '#002e6e' },
} as const;
export type ReceiptApp = keyof typeof STYLE;

/** A phone screenshot of a successful UPI payment. */
export async function receiptPng(p: { app: ReceiptApp; amount: string; direction: 'out' | 'in'; party: string; partyVpa: string; self: string; selfBank: string; utr: string; when: string; data: unknown }) {
  const st = STYLE[p.app];
  const title = p.direction === 'out' ? `Paid to ${p.party}` : `Received from ${p.party}`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="540" height="1080">
  <rect width="540" height="1080" fill="#ffffff"/>
  <rect width="540" height="36" fill="#111"/>
  <text x="24" y="25" font-family="Helvetica, Arial" font-size="16" fill="#fff">9:41</text>
  <text x="470" y="25" font-family="Helvetica, Arial" font-size="16" fill="#fff">5G ▮▮</text>
  <text x="270" y="25" text-anchor="middle" font-family="Helvetica, Arial" font-size="13" fill="#9aa0a6">DEMO RECEIPT · NOT A REAL PAYMENT</text>
  <rect y="36" width="540" height="72" fill="${st.bar}"/>
  <text x="24" y="82" font-family="Helvetica, Arial" font-size="26" font-weight="700" fill="#fff">${st.name}</text>
  <circle cx="270" cy="210" r="56" fill="#1e8e3e"/>
  <path d="M242 210 l19 19 l38 -40" stroke="#fff" stroke-width="11" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
  <text x="270" y="318" text-anchor="middle" font-family="Helvetica, Arial" font-size="22" fill="#5f6368">${p.direction === 'out' ? 'Payment successful' : 'Money received'}</text>
  <text x="270" y="398" text-anchor="middle" font-family="Helvetica, Arial" font-size="60" font-weight="700" fill="#202124">${esc(p.amount)}</text>
  <text x="270" y="456" text-anchor="middle" font-family="Helvetica, Arial" font-size="24" fill="#202124">${esc(title)}</text>
  <text x="270" y="490" text-anchor="middle" font-family="Helvetica, Arial" font-size="19" fill="#5f6368">${esc(p.partyVpa)}</text>
  <line x1="32" y1="540" x2="508" y2="540" stroke="#dadce0"/>
  <text x="32" y="586" font-family="Helvetica, Arial" font-size="18" fill="#5f6368">UPI transaction ID</text>
  <text x="32" y="618" font-family="Menlo, monospace" font-size="24" fill="#202124">${esc(p.utr)}</text>
  <text x="32" y="672" font-family="Helvetica, Arial" font-size="18" fill="#5f6368">${p.direction === 'out' ? 'From' : 'To'}</text>
  <text x="32" y="704" font-family="Helvetica, Arial" font-size="22" fill="#202124">${esc(p.self)} · ${esc(p.selfBank)}</text>
  <text x="32" y="758" font-family="Helvetica, Arial" font-size="18" fill="#5f6368">${esc(p.when)}</text>
  <rect x="32" y="830" width="476" height="64" rx="32" fill="none" stroke="${st.accent}" stroke-width="2"/>
  <text x="270" y="870" text-anchor="middle" font-family="Helvetica, Arial" font-size="20" fill="${st.accent}">Share screenshot</text>
</svg>`;
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  return injectMockText(png, JSON.stringify(p.data));
}

/** A printed (thermal-style) shop bill with GST and a grand total. */
export async function billPng(p: { shop: string; gstin: string; billNo: string; date: string; items: [string, string][]; subTotal: string; gst: string; total: string; paidBy: string; data: unknown }) {
  const rows = p.items.map(([n, a], i) => `<text x="40" y="${330 + i * 36}" font-family="Menlo, monospace" font-size="20" fill="#222">${esc(n)}</text><text x="480" y="${330 + i * 36}" text-anchor="end" font-family="Menlo, monospace" font-size="20" fill="#222">${esc(a)}</text>`).join('');
  const y = 330 + p.items.length * 36 + 20;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="520" height="${y + 280}">
  <rect width="100%" height="100%" fill="#fbf8f1"/>
  <text x="260" y="70" text-anchor="middle" font-family="Helvetica, Arial" font-size="30" font-weight="700" fill="#111">${esc(p.shop.toUpperCase())}</text>
  <text x="260" y="104" text-anchor="middle" font-family="Helvetica, Arial" font-size="17" fill="#444">12, Gandhi Road, Coimbatore 641001</text>
  <text x="260" y="130" text-anchor="middle" font-family="Helvetica, Arial" font-size="17" fill="#444">GSTIN ${esc(p.gstin)}</text>
  <text x="260" y="178" text-anchor="middle" font-family="Helvetica, Arial" font-size="22" font-weight="700" fill="#111">TAX INVOICE</text>
  <text x="40" y="226" font-family="Menlo, monospace" font-size="18" fill="#222">Bill No: ${esc(p.billNo)}</text>
  <text x="480" y="226" text-anchor="end" font-family="Menlo, monospace" font-size="18" fill="#222">Date: ${esc(p.date)}</text>
  <line x1="40" y1="250" x2="480" y2="250" stroke="#999" stroke-dasharray="6 5"/>
  <text x="40" y="286" font-family="Menlo, monospace" font-size="18" fill="#555">Item</text>
  <text x="480" y="286" text-anchor="end" font-family="Menlo, monospace" font-size="18" fill="#555">Amount</text>
  ${rows}
  <line x1="40" y1="${y}" x2="480" y2="${y}" stroke="#999" stroke-dasharray="6 5"/>
  <text x="40" y="${y + 36}" font-family="Menlo, monospace" font-size="20" fill="#222">Sub total</text><text x="480" y="${y + 36}" text-anchor="end" font-family="Menlo, monospace" font-size="20" fill="#222">${esc(p.subTotal)}</text>
  <text x="40" y="${y + 70}" font-family="Menlo, monospace" font-size="20" fill="#222">GST 18%</text><text x="480" y="${y + 70}" text-anchor="end" font-family="Menlo, monospace" font-size="20" fill="#222">${esc(p.gst)}</text>
  <text x="40" y="${y + 118}" font-family="Menlo, monospace" font-size="26" font-weight="700" fill="#111">GRAND TOTAL</text><text x="480" y="${y + 118}" text-anchor="end" font-family="Menlo, monospace" font-size="26" font-weight="700" fill="#111">₹${esc(p.total)}</text>
  <text x="40" y="${y + 166}" font-family="Menlo, monospace" font-size="18" fill="#222">Paid by: ${esc(p.paidBy)}</text>
  <text x="260" y="${y + 230}" text-anchor="middle" font-family="Helvetica, Arial" font-size="18" fill="#555">Thank you! Visit again.</text>
</svg>`;
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  return injectMockText(png, JSON.stringify(p.data));
}
