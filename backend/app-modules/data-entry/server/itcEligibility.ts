/**
 * May the GST printed on a purchase / expense be claimed? Section 17(5) of the CGST Act, decided from the bill's own
 * words, the supplier, what the client trades in, and nothing else. Applied when a voucher is built for Books, on the
 * rows the shared posting rules wrote: those rules, and how a message or bill is read, are not changed.
 *
 *   blocked   cars, two-wheelers and other passenger vehicles (13 seats or fewer), their hire, repair and insurance;
 *             restaurant food and catering; health / life insurance; club membership; personal use
 *             → the GST is part of the cost
 *   eligible  goods vehicles, vehicles of more than 13 seats; the same things when the client deals in them (a car
 *             dealer, a travels business, a food business), and what the person says is claimable
 *   review    it could be either (a "vehicle" of no stated kind, food goods, gifts, a car for resale): a person decides
 *   null      nothing here is restricted: the credit is taken as printed
 */
import type { BookEntry } from '@ledgerlens/core/books-model';
import type { AuditosRows } from '../../ledger/ui/auditos-export';

export interface ItcVerdict { verdict: 'blocked' | 'eligible' | 'review'; why: string }
export interface ItcContext {
  clientName: string;
  /** what the client's own sales bills say it sells */
  sells: string;
  /** the GST on the client's own sales bills: all at 5%, some higher, or none seen */
  gstOnSales?: 'five' | 'more' | null;
  /** a person approved the entry */
  reviewed: boolean;
}

const SAID_NO = /\b(no itc|itc (is )?(not|in)[ -]?(claimed|claimable|eligible|available|allowed)|ineligible itc|gst not (claimed|claimable))\b/;
const SAID_YES = /\b(itc (is )?(claimed|claimable|eligible|allowed)|claim itc|gst claimable)\b/;
const GOODS_VEHICLE = /\b(lorry|lorries|trucks?|tempos?|tippers?|tractors?|trailers?|dumpers?|goods (vehicle|carrier|auto)s?|pick ?ups?|tata ace|delivery van|forklifts?|jcb|excavators?|cranes?)\b/;
const NOT_A_CAR = /\b(car|bike|cycle) (parking|park|shed|lift|charger|stand)s?\b/g;
const PASSENGER = /\b(cars?|sedans?|suvs?|hatchbacks?|motor ?(cars?|bikes?|cycles?)|two wheelers?|scooters?|scooty|bikes?|passenger vehicles?|cabs?|taxis?)\b/;
const SOME_VEHICLE = /\b(motor )?vehicles?\b|\bbus(es)?\b/;
const FOOD_SERVICE = /\b(restaurants?|catering|caterers?|canteen|meals?|lunch|dinner|breakfast|buffet|refreshments?|food (bill|expenses?|and beverages?)|staff (food|tea|snacks))\b/;
const OBLIGED = /\b(factory|statutory|obligat\w+|factories act)\b/;
const FOOD_GOODS = /\b(foods?|snacks?|tea|coffee|biscuits?|sweets?|beverages?|juices?|soft drinks?|bakery|cakes?)\b/;
const PERSONAL_COVER = /\b((health|medical|mediclaim|life) insurance|mediclaim|club (membership|subscription|fees?)|gym|beauty treatment|cosmetic surgery|personal use|personal expenses?)\b/;
const GIFT = /\bgifts?\b/;
const RESALE = /\b(resale|re sale|for sale|stock in trade)\b/;

const MOTOR_TRADE = /\b(motors?|cars?|automobiles?|auto dealers?)\b/;
const PASSENGER_TRADE = /\b(travels?|cabs?|taxis?|tours?|driving school)\b/;
const FOOD_TRADE = /\b(restaurants?|hotels?|caterers?|catering|foods?|bakery|bakers|sweets?|cafe|mess|canteen|snacks|beverages?|provisions?|super ?market|groceries|grocers?|departmental)\b/;

/** Sells prepared food as a service. At 5% that supply carries no input credit (Notification 11/2017-CTR, entry 7). */
const RESTAURANT_TRADE = /\b(restaurants?|hotels?|caterers?|catering|cafe|mess|canteen|bhavans?|biryani|eatery|food court|dhaba)\b/;
const EATING_PLACE = /\b(restaurants?|hotels?|caterers?|catering|cafe|mess|canteen|bhavans?|biryani|eatery|dhaba|swiggy|zomato)\b/;
/** A description that does not say what was bought. */
const VAGUE = /^ ?(bill|bills|amount|total|service|services|charges?|payment|paid|invoice|for|towards|being|of|the|as|per|dated|no|\d+| )+$/;

const plain = (...s: (string | null | undefined)[]) => ` ${s.filter(Boolean).join(' . ').toLowerCase()
  .replace(/\bfrom [^.]*\.(xlsx?|csv|pdf)\b/g, ' ') // the register's file name says nothing about the purchase
  .replace(/[^a-z0-9.]+/g, ' ').replace(/\s+/g, ' ')} `;

/** The GST an entry would claim, in paise (0: none, or not an inward bill). */
export function claimedGst(e: BookEntry): number {
  const t = e.bill ? (e.bill.kind === 'purchase' || e.bill.kind === 'purchase_return' ? e.bill : null) : e.expenseTax;
  return t ? (t.cgstPaise ?? 0) + (t.sgstPaise ?? 0) + (t.igstPaise ?? 0) + (t.cessPaise ?? 0) : 0;
}

export function itcVerdict(e: BookEntry, ctx: ItcContext): ItcVerdict | null {
  if (!claimedGst(e)) return null;
  const asset = !!e.bill?.asset;
  const said = plain(e.caption, e.narration, e.bill?.assetName).replace(NOT_A_CAR, ' ');
  const supplier = plain(e.partyName);
  const trade = plain(ctx.clientName);
  const sells = plain(ctx.sells).replace(NOT_A_CAR, ' ');
  const no = (why: string): ItcVerdict => ({ verdict: 'blocked', why });
  const yes = (why: string): ItcVerdict => ({ verdict: 'eligible', why });
  const ask = (why: string): ItcVerdict => (ctx.reviewed ? yes('approved by a person') : { verdict: 'review', why });

  if (SAID_NO.test(said)) return no('marked as not claimed');
  if (SAID_YES.test(said)) return yes('marked as claimable');
  if (/\bpersonal (use|expenses?)\b/.test(said)) return no('personal use');

  if (RESTAURANT_TRADE.test(trade) && ctx.gstOnSales !== 'more') {
    if (ctx.gstOnSales === 'five') return no('the client sells food at 5% GST, which carries no input credit');
    return ask('a restaurant charging 5% GST claims no input credit; its own sales bills do not show its rate yet');
  }

  if (GOODS_VEHICLE.test(said)) return yes('goods vehicle');
  const seats = Number(/\b(\d{1,2}) ?seat(er|s)?\b/.exec(said)?.[1] ?? 0);
  if (seats > 13) return yes(`vehicle of ${seats} seats`);
  if (PASSENGER.test(said) || (SOME_VEHICLE.test(said) && seats > 0)) {
    if (PASSENGER_TRADE.test(trade)) return yes('the client carries passengers');
    if (MOTOR_TRADE.test(trade) || PASSENGER.test(sells)) return asset ? ask('a car kept by a business that sells cars') : yes('the client deals in vehicles');
    return RESALE.test(said) ? ask('a passenger vehicle said to be for resale') : no('passenger vehicle');
  }
  if (PERSONAL_COVER.test(said)) return no('health / life insurance, club or personal benefit');
  if (SOME_VEHICLE.test(said)) return ask('a vehicle: for goods, or for passengers?');

  // The message says it was for the staff: not for sale, whatever the client deals in.
  if ((FOOD_GOODS.test(said) || FOOD_SERVICE.test(said)) && /\b(staffs?|employees?|workers?|labours?|labourers)\b/.test(said) && !OBLIGED.test(said)) return no('food for the staff');
  const foodTrade = FOOD_TRADE.test(trade) || FOOD_SERVICE.test(sells) || FOOD_GOODS.test(sells);
  if (FOOD_SERVICE.test(said)) return foodTrade ? yes('the client deals in food') : OBLIGED.test(said) ? ask('a canteen the law may require') : no('food and catering');
  if (FOOD_GOODS.test(said) || FOOD_SERVICE.test(supplier) || EATING_PLACE.test(supplier)) return foodTrade ? yes('the client deals in food') : ask('food: for staff or guests, or for sale?');
  if (GIFT.test(said)) return ask('gifts');
  if (e.expenseBill && said.trim() && VAGUE.test(said.replace(/\./g, ' '))) return ask('the bill does not say what was bought');
  return null;
}

const INPUT = /^input (cgst|sgst|igst|cess)$/i;
const ROUND = /^round off$/i;
const LEDGER = 4, SIDE = 5, AMOUNT = 6, NOTE = 7;
const paise = (s: string) => Math.round(Number(s) * 100);
const rupees = (p: number) => (p / 100).toFixed(2);

/** The voucher with its input GST made part of the cost (the party, the total and a reverse-charge liability stay). */
export function withoutCredit(r: AuditosRows, why: string): AuditosRows {
  const tax = r.vouchers.filter((v) => INPUT.test(v[LEDGER]!));
  if (!tax.length) return r;
  const side = tax[0]![SIDE]!;
  const cost = r.vouchers.find((v) => v[SIDE] === side && !INPUT.test(v[LEDGER]!) && !ROUND.test(v[LEDGER]!));
  if (!cost) return r;
  const total = tax.reduce((n, v) => n + paise(v[AMOUNT]!), 0);
  const note = (v: string[]) => [v[NOTE], `GST not claimed: ${why}`].filter(Boolean).join(' · ');
  return {
    ...r,
    ledgers: r.ledgers.filter((l) => !INPUT.test(l[0]!)),
    vouchers: r.vouchers.filter((v) => !tax.includes(v)).map((v) => v.map((c, i) => (i === NOTE ? note(v) : i === AMOUNT && v === cost ? rupees(paise(c) + total) : c))),
  };
}

/**
 * The voucher of an expense whose head alone made the posting rules leave the GST in the cost ("Vehicle Insurance" of
 * a lorry), with that GST claimed after all. Only when the bill's own figures add up.
 */
export function withCredit(r: AuditosRows, e: BookEntry): AuditosRows {
  const t = e.expenseTax;
  if (!t || e.bill || r.errors.length || r.vouchers.some((v) => INPUT.test(v[LEDGER]!))) return r;
  const taxes = ([['Input CGST', t.cgstPaise], ['Input SGST', t.sgstPaise], ['Input IGST', t.igstPaise], ['Input Cess', t.cessPaise ?? null]] as const).filter((x): x is [(typeof x)[0], number] => (x[1] ?? 0) > 0);
  const tax = taxes.reduce((n, [, p]) => n + p, 0);
  const cost = r.vouchers.find((v) => v[SIDE] === 'dr');
  const left = e.amountPaise - tax;
  if (!cost || !tax || left <= 0 || paise(cost[AMOUNT]!) !== e.amountPaise || (t.taxablePaise && Math.abs(left - t.taxablePaise) > 100)) return r;
  return {
    ...r,
    ledgers: [...r.ledgers, ...taxes.map(([n]) => [n, 'Duties & Taxes', '0', 'dr', '', '', ''])],
    vouchers: r.vouchers.flatMap((v) => (v === cost
      ? [v.map((c, i) => (i === AMOUNT ? rupees(left) : c)), ...taxes.map(([n, p]) => v.map((c, i) => (i === LEDGER ? n : i === AMOUNT ? rupees(p) : c)))]
      : [v])),
  };
}
