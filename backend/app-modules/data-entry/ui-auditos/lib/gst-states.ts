/** GST state / UT codes (first two digits of a GSTIN), for the Place of supply dropdown. */
export const GST_STATES: [code: string, name: string][] = [
  ['01', 'Jammu & Kashmir'], ['02', 'Himachal Pradesh'], ['03', 'Punjab'], ['04', 'Chandigarh'], ['05', 'Uttarakhand'],
  ['06', 'Haryana'], ['07', 'Delhi'], ['08', 'Rajasthan'], ['09', 'Uttar Pradesh'], ['10', 'Bihar'], ['11', 'Sikkim'],
  ['12', 'Arunachal Pradesh'], ['13', 'Nagaland'], ['14', 'Manipur'], ['15', 'Mizoram'], ['16', 'Tripura'],
  ['17', 'Meghalaya'], ['18', 'Assam'], ['19', 'West Bengal'], ['20', 'Jharkhand'], ['21', 'Odisha'],
  ['22', 'Chhattisgarh'], ['23', 'Madhya Pradesh'], ['24', 'Gujarat'], ['26', 'Dadra & Nagar Haveli and Daman & Diu'],
  ['27', 'Maharashtra'], ['29', 'Karnataka'], ['30', 'Goa'], ['31', 'Lakshadweep'], ['32', 'Kerala'],
  ['33', 'Tamil Nadu'], ['34', 'Puducherry'], ['35', 'Andaman & Nicobar Islands'], ['36', 'Telangana'],
  ['37', 'Andhra Pradesh'], ['38', 'Ladakh'], ['97', 'Other Territory'], ['96', 'Foreign country'],
];

/** The state code a party ledger implies: its GSTIN's first two digits, else its State name. '' if unknown. */
export function stateCodeOf(l: { gstin?: string | null; state?: string | null } | undefined): string {
  const g = l?.gstin?.trim().slice(0, 2) ?? '';
  if (GST_STATES.some(([c]) => c === g)) return g;
  const s = l?.state?.trim().toLowerCase();
  return (s && GST_STATES.find(([, n]) => n.toLowerCase() === s)?.[0]) || '';
}
