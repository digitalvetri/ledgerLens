/**
 * Everyday wordings of a business cost, found anywhere in a message ("lawyer consultation", "shop insurance renewal",
 * "late fee for gst"), and the usual account of each. The specific wording comes first: a late fee on GST is a penalty,
 * not GST. General for any trade and client; the client's own ledger of the kind is used when Books has one. Money that
 * is an advance, a loan, a deposit or a refund is never a cost, whatever it was for. Pure, rules only.
 */
export interface CostHead { name: string; under: string; /** the client's own ledger of this kind (lower case) */ like: RegExp }

const EXP = 'Indirect Expenses';
const cost = (words: string, name: string, like: RegExp, under = EXP): [RegExp, CostHead] => [new RegExp(` (?:${words}) `), { name, under, like }];
const KIN = '(?:wife|husband|son|daughter|kids?|children|family|mother|father|mom|mum|dad|amma|appa|parents)';

const TABLE: [RegExp, CostHead][] = [
  cost(`(?:school|college|tuition|exam|hostel) (?:fees?|books?|uniform)|for (?:my )?(?:house|home|veedu|${KIN})|${KIN} (?:hospital|medical|medicines?|school|college|tuition|dress|birthday|marriage|wedding) ?\\w*|(?:my |own )?(?:house|home) (?:rent|groceries|grocery|expenses?|eb|electricity)`, 'Drawings', /drawings?/, 'Capital Account'),
  cost('late (?:fees?|filing fees?|payment (?:charges?|interest|fees?))|penal(?:ty|ties)|fines? (?:to|for|paid)|(?:traffic|police|gst|rto|income tax) fines?|fines?', 'Penalty & Late Fees', /^(penalt(y|ies)|late fees?|fines?)\b/),
  cost('(?:\\w+ )?(?:machine|machinery|vehicle|lorry|truck|van|car|bike|two wheeler|ac|generator|lift|computer) (?:service|servicing|serviced|repair(?:ing|s)?|maintenance|puncture|tyres?(?: puncture| change)?)|(?:\\w+ )?(?:motor|coil) (?:re)?winding|battery (?:water|acid)|coolant|engine oil|grease|(?:tyres?|tubes?) (?:puncture|change|changed|replacement)|puncture', 'Repairs & Maintenance', /^repairs?( (&|and) maintenance)?$/),
  cost('professional tax|profession tax', 'Professional Tax', /^profession(al)? tax/),
  cost('(?:property|house|land|water|corporation|panchayat|municipal|municipality|road|vehicle) tax(?:es)?', 'Rates & Taxes', /^(rates? (&|and) taxes|property tax)$/),
  cost('(?:trade |drug |food |shop |factory |labour )?licen[cs]e(?: renewal| fees?)?|fssai|(?:weighing|scale|weight) (?:\\w+ )?stamping|(?:shop|company|udyam|msme|iso|trademark) registration', 'Licence & Registration Fees', /^licen[cs]e/),
  cost('(?:debit card|credit card|atm card|atm|cheque book|cheque return|cheque bounce|demand draft|dd|locker|minimum balance|swipe machine|pos machine|card machine|annual card)(?: annual| yearly)? (?:charges?|fees?|rent)|bank locker(?: rent)?|bank (?:\\w+ )?(?:charges?|fees?)', 'Bank Charges', /^bank charges?$/),
  cost('(?:shop|stock|fire|vehicle|bike|car|staff|group|marine|goods|office|factory|lorry|tempo|health|building)? ?insurance(?: renewal| premium| policy)?', 'Insurance', /^insurance/),
  cost('(?:gst|tds|income tax|itr|roc|tax|return|returns|pf|esi) (?:returns? )?(?:filing|consultants?|consultancy|registration|filed)(?: fees?| charges?)?|(?:accounting|accountant|consultants?|consultation|consultancy|consulting|professional|architect|designer|engineer) (?:fees?|charges?|consultation)', 'Professional Fees', /^(professional|consultancy|consulting) (charges|fees)/),
  cost('lawyers?|advocates?|vakil|legal (?:\\w+ )?(?:fees?|charges?|notice|consultation)|notary|stamp ?papers?|affidavit|(?:rental |lease )?agreement (?:charges?|registration|typing)', 'Legal Charges', /^legal (charges|fees|expenses)/),
  cost('(?:light|eb|current|electric(?:ity)?|power) (?:bill|charges?)', 'Electricity', /^electricity/),
  cost('wi ?fi|broadband|internet|fib(?:er|re)(?: net)?|act fibernet|jio ?fib(?:er|re)|airtel xstream', 'Internet Charges', /^(internet|broadband)/),
  cost('(?:web ?site|domain|hosting|server|software|google (?:one|workspace|storage|drive)|cloud storage|icloud|chat ?gpt|canva|zoho|tally|microsoft|ms office|office 365|antivirus|app|billing software|zoom|netflix|adobe)(?: (?:renewal|hosting|subscription|development|design|designing|maintenance|amc|licen[cs]e|plan|storage|charges?|fees?|yearly|monthly|domain|recharge))+|software|domain(?: renewal)?|web ?hosting|(?:monthly|yearly|annual) subscription|subscription', 'Software & Subscriptions', /^(software|subscriptions?)/),
  cost('advertisements?|advertising|(?:newspaper|paper|magazine|radio|tv|cable tv|bus|auto|google|online|justdial|just dial|indiamart|sulekha) (?:ads?|advertisements?|promotions?)|just ?dial|india ?mart|(?:shop )?(?:name|sign|led) boards?|hoardings?|pamphlet distribution|influencer', 'Advertisement', /^advertis/),
  cost('news ?papers? \\w+ ads?', 'Advertisement', /^advertis/),
  cost('news ?papers?(?: bill)?|magazines?', 'Newspaper & Periodicals', /^news ?paper/),
  cost('(?:visiting|business|id|wedding|invitation) cards?|bill ?books?|letter ?heads?|(?:flex|banner|poster|pamphlet|notice|sticker|label|tag)s?(?: printing| design)?|printing|print ?outs?|station[ae]ry|pens?|note ?books?|files?|a4 (?:sheets?|papers?|bundles?)|paper bundles?|rubber stamps?|photo ?(?:prints?|copy|copies|frames?)|calculators?|staplers?|registers?', 'Printing & Stationery', /station[ae]ry/),
  cost('keyboards?|mouse|pen ?drives?|hard ?disks?|chargers?|adapters?|(?:hdmi|usb|lan|printer|data) cables?|routers?|modems?|(?:ink|toner) cartridges?|(?:computer|laptop|system|printer) (?:accessories|service|formatting|ram|battery|ink|parts?)|ups battery', 'Computer Maintenance', /^computer (maintenance|expenses|repairs?|accessories)/),
  cost('(?:un ?)?loading(?: and (?:un ?)?loading)?(?: charges?| labour| kooli)?|load ?man|loadmen|load men|hamali', 'Loading & Unloading Charges', /^(un)?loading|^hamali|^coolie/),
  cost('(?:crane|jcb|hitachi|bulldozer|scaffolding|shamiana|pandal|chairs?|vessels?|sound system|projector|machine|equipment|generator|forklift) (?:hire|hiring|rent|rental)(?: charges?)?', 'Hire Charges', /^(hire|hiring|equipment hire)/),
  cost('freight|lorry(?: (?:hire|rent|freight|charges?|booking|vadagai))+|(?:tempo|truck|mini lorry|van|tata ace|vehicle|goods auto) (?:hire|rent|rental|charges?|freight)|(?:delivery|transport|transportation|shifting|cartage|parcel service) (?:charges?|boy charges?)|cartage|porter charges?|(?:goods|materials?|stock|tiles?|products?|orders?|parcels?) delivery', 'Transport Charges', /^(transport|freight|carriage)/),
  cost('\\w+ stitching|(?:stitching|tailoring|embroidery|polishing|dyeing|knitting|weaving|cutting|welding|fabrication|plating|grinding|moulding|powder coating|lamination|washing and ironing|ironing) (?:job )?(?:charges?|work|works|bill)|tailor(?:ing)?(?: charges?)?|job ?works?(?: charges?)?', 'Job Work Charges', /^job ?work/, 'Direct Expenses'),
  cost('(?:house ?keeping|cleaning|sweeping|sweeper|garbage|waste|toilet|dust ?bins?|drainage|septic tank|pest control)(?: (?:items?|materials?|charges?|collection|work|service|cleaning|liquid|removal|lady))*|phenyl|harpic|brooms?|mops?|acid bottles?', 'Cleaning & Housekeeping', /^(cleaning|house ?keeping)/),
  cost('(?:cctv|ac|roof|floor|door|shutter|lock|tap|pipe|motor|pump|fan|light|bulb|tube ?light|switch|wiring|electrical|electrician|plumbing|plumber|carpentry|carpenter|civil|painting|mason|fire extinguisher|glass|lift|generator|inverter|ups|fridge|furniture|building|shop|office|machine|machinery|vehicle) (?:work|works|repair(?:ing)?|repaired|service|servicing|refill(?:ing)?|gas filling|change|changed|replacement|replaced|fitting|fixing|installation|oil|spares?|spare parts?|charges?|amc)|(?:led )?(?:bulbs?|tube ?lights?)|white ?wash(?:ing)?|spare ?parts?|spares?|painting|amc(?: charges?)?|refilling|(?:inverter|ups|bike|car|vehicle|lorry) (?:battery|tyres?)(?: \\w+)?', 'Repairs & Maintenance', /^repairs?( (&|and) maintenance)?$/),
  cost('pooja|puja|poojai|ayudha pooja|homam|garlands?|flowers?(?: for (?:pooja|shop|office))?|camphor|agarbathi', 'Pooja Expenses', /^(pooja|puja)/),
  cost('donations?|charity|nankodai|annadhanam|(?:temple|kovil|church|mosque) (?:donation|festival|contribution|fund)', 'Donation', /^donations?/),
  cost('(?:gifts?|sweets|sweet box(?:es)?|diar(?:y|ies)|calendars?|lunch|dinner|treat|tea|food|snacks|(?:cold |cool )?drinks|juice) (?:for|to|with) (?:our |the )?(?:customers?|clients?|dealers?|suppliers?|guests?|buyers?)|(?:customer|client|dealer) (?:gifts?|entertainment|treat|lunch|dinner)', 'Business Promotion', /^(business|sales) promotion/),
  cost('(?:first ?aid|uniforms?|id cards?|helmets?|gloves|shoes|medicines?|medical|hospital|sweets|gifts?|dress|snacks|lunch|dinner|treat|tour|party|cake|water cans?|bonus gifts?)(?: \\w+){0,2} (?:for|to) (?:the |our |all )?(?:staffs?|workers?|employees|labours?|labourers|(?:\\w+ )?boys|team)|(?:staff|workers?|employees?) (?:uniforms?|medical|hospital|medicines?|sweets|gifts?|tour|party|treat|room|accommodation|safety)|first ?aid(?: kit| box)?|(?:can |drinking )?water cans?|ice (?:and|cubes?|bar)|(?:health|medical|eye) (?:check ?up|camp)|paal|(?:gas )?cylinder(?: gas)? for (?:the )?(?:canteen|staff|mess)', 'Staff Welfare', /^staff welfare/),
  cost('(?:staff |diwali |deepavali |pongal |festival |yearly )?bonus', 'Bonus', /^(staff )?bonus/),
  cost('incentives?|over ?time|ot (?:amount|wages|charges)', 'Staff Incentive', /^(staff )?incentive/),
  cost('train(?:ing)? (?:fees?|programme|program|charges?)|seminar|workshop fees?|course fees?', 'Training Expenses', /^training/),
  cost('(?:exhibition|expo|trade fair|stall (?:rent|fees?|booking))(?: (?:rent|fees?|charges?|booking|stall))*', 'Exhibition Expenses', /^exhibition/),
  cost('(?:membership|association|sangam|chamber)(?: (?:fees?|subscription|renewal|santha|charges?))+|santha', 'Membership & Subscription', /^(membership|subscription)/),
  cost('security (?:guard|service|agency|man)(?: \\w+)?|watch ?man(?: salary)?', 'Security Charges', /^(security|watchman)/),
  cost('raw ?materials?|goods purchased', 'Purchases', /^purchases?$/, 'Purchase Accounts'),
  cost('pack(?:ing|aging)(?: \\w+)?|(?:plastic|paper|carry) (?:covers?|bags?|boxes)|carton box(?:es)?|cartons?|bubble wrap|cello ?tapes?|poly ?bags?|poly ?covers?|gunny bags?', 'Packing Material', /^pack(ing|aging)/),
  cost('(?:railway |train |bus |local )?parcel (?:charges?|service|booking)|courier (?:office|service|boy)|return courier(?: charges?)?|(?:speed|registered) post|post office charges?|postage', 'Courier', /^(courier|postage)/),
  cost('hotel (?:room|stay|booking|rooms)|lodge|room rent for|(?:flight|air|bus|train|cab|taxi|auto) (?:tickets?|fare|charges?|booking)|(?:driver )?batta', 'Travelling Expenses', /^travell?ing/),
  cost('(?:gas )?cylinders?(?: gas| refill)?|lpg|cooking gas', 'Fuel', /^(fuel|gas)/),
  cost('(?:guest|customer|client) (?:food|refreshments?|snacks)|refreshments?', 'Staff Welfare', /^staff welfare/),
  // Anything else serviced or repaired, whatever it is.
  cost('(?!(?:catering|customer|delivery|taxi|cab|travel|manpower|security|bus|van|room|food|web|online|mobile|cloud) )\\w+ (?:service|servicing|serviced|repair(?:ing|s|ed)?)|(?:carpentry|plumbing|electrical|mason(?:ry)?|tiles?|false ceiling|interior) works?', 'Repairs & Maintenance', /^repairs?( (&|and) maintenance)?$/),
];

/** Money of these kinds is on a person's or a bank's account, or its cost cannot be told: not decided here. */
const NOT_A_COST = / (advances?|adv|loans?|emi|instal?lments?|deposits?|deposited|refund(?:ed)?|returned|return back|balance|dues?|settle(?:d|ment)|transfer(?:red)?|sold|sales?|prepaid|outstanding|payable|against|principal|capital|new|purchased?|bought) /;

const clean = (s: string) => ` ${s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()} `;

/** The cost a message names, or null. `party`: a name given after "to" / "from" or known in Books, whose words say nothing of the cost. */
export function costSaid(text: string | null | undefined, party?: string | null): CostHead | null {
  let t = clean(text ?? '');
  const who = clean(party ?? '').trim();
  if (who) t = t.replace(` ${who} `, ' | ');
  t = t.replace(/ new year /g, ' newyear ');
  if (NOT_A_COST.test(t)) return null;
  return TABLE.find(([re]) => re.test(t))?.[1] ?? null;
}

/** Words that would be read as a name ("paid 999 wifi bill") but are only what was paid for. */
export function isOnlyCost(words: string | null | undefined): boolean {
  const t = clean(words ?? '');
  if (!t.trim()) return false;
  let left = t;
  for (const [re] of TABLE) left = left.replace(new RegExp(re.source, 'g'), ' ').replace(/^\s*/, ' ').replace(/\s*$/, ' ');
  return left !== t && left.replace(/ (and|bill|charges?|fees?|office|shop|staff|items?|work|renewal|for|the) (?=)/g, ' ').trim() === '';
}
