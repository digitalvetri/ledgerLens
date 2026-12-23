/**
 * Which of a client's own Fixed Assets ledgers an asset belongs to, when the Books keep one ledger per class
 * ("Computers & Peripherals", "Furniture & Fixtures") rather than one per asset. Decided only by unmistakable words of
 * the asset (laptop, printer, chair…) against the class words in the ledger's name, and only when exactly one of the
 * client's ledgers is that class — never guessed between two. Accumulated depreciation ledgers are never a class.
 */
const CLASSES: { asset: RegExp; ledger: RegExp }[] = [
  { asset: /\b(computers?|laptops?|desktops?|monitors?|printers?|scanners?|servers?|ups|peripherals?|notebook pc|tablets?)\b/i, ledger: /\bcomputers?\b|\bperipherals?\b|\bit (equipment|assets)\b/i },
  { asset: /\b(furniture|chairs?|tables?|desks?|workstations?|cabinets?|cupboards?|sofas?|almirahs?|racks?|fixtures?)\b/i, ledger: /\bfurniture\b|\bfixtures?\b/i },
  { asset: /\b(cars?|vehicles?|bikes?|scooters?|two wheelers?|motor ?cycles?|vans?|trucks?)\b/i, ledger: /\bvehicles?\b|\bmotor (car|vehicles?)\b/i },
  { asset: /\b(machines?|machinery|plant|generators?|dg set|compressors?)\b/i, ledger: /\bmachinery\b|\bplant\b/i },
  { asset: /\b(air ?conditioners?|a\/?c units?|split ac|refrigerators?|fridges?|water purifiers?|projectors?|cctv|cameras?)\b/i, ledger: /\b(office|electrical) equipments?\b|\bequipments?\b/i },
  { asset: /\b(mobiles?|phones?|smartphones?)\b/i, ledger: /\bmobiles?\b|\bphones?\b/i },
  { asset: /\bsoftware|licen[cs]es?\b/i, ledger: /\bsoftware\b|\bintangible\b/i },
];
const ACC_DEP = /acc(umulated)?\.?\s*dep|depreciation (reserve|fund)|provision for depreciation/i;

/** Whether the words name something of a fixed-asset class (a laptop, a chair, a bike). */
export const assetNamed = (text: string) => CLASSES.some((c) => c.asset.test(text));

export function classLedgerFor<L extends { name: string }>(asset: string, faLedgers: L[]): L | undefined {
  const pool = faLedgers.filter((l) => !ACC_DEP.test(l.name));
  const cls = CLASSES.filter((c) => c.asset.test(asset));
  if (cls.length !== 1) return undefined;
  const hits = pool.filter((l) => cls[0]!.ledger.test(l.name));
  return hits.length === 1 ? hits[0] : undefined;
}
