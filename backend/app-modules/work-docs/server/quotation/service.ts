/* eslint-disable @typescript-eslint/no-explicit-any -- rows from the Prisma-style layer are untyped, as Prisma results were typed by Prisma */
import { prisma } from '../../../data-entry/server/lib/prisma';
import { ApiError } from '../../../data-entry/server/lib/http';
import { assertCanSeeClient, assertCanSeeLead, assignedClientIds, type Scope, type Session } from '../lib/auth';
import { nextQuotationCode } from '../lib/codes';
import { attachParties, clientIdsMatching, type ClientRef } from '../lib/parties';
import { computeTotals, type LineInput } from './totals';
import { firmGstin, resolveInterState } from './supply';

/**
 * QUOTATION SERVICE — Document formats → Quotations (AuditOS modules/quotation/service.ts).
 *
 * The one writer of quotation rows. Three properties hold here rather than in the UI:
 *  1. TOTALS ARE DERIVED. Every write recomputes them from the items via totals.ts.
 *  2. A SENT QUOTATION IS FROZEN. Once it leaves draft you revise it, which creates a new draft.
 *  3. THE STATUS FLOW IS A MACHINE, not a settable field (see TRANSITIONS).
 *
 * LedgerLens differences: the party is a LedgerLens client (no leads, no organizations, no employees), and
 * there is no invoice / task module, so "convert to invoice / task" is not offered.
 */

export const QUOTATION_STATUSES = ['draft', 'sent', 'accepted', 'rejected', 'expired'] as const;
export type QuotationStatus = (typeof QUOTATION_STATUSES)[number];

/** Who may follow whom. `expired` is DERIVED on read (validUntil in the past) and never stored. */
const TRANSITIONS: Record<QuotationStatus, QuotationStatus[]> = {
  draft: ['sent'],
  sent: ['accepted', 'rejected'],
  accepted: [],
  rejected: [],
  expired: [],
};

function effectiveStatus(row: { status: string; validUntil: string }, today: string): string {
  if (row.status === 'sent' && row.validUntil < today) return 'expired';
  return row.status;
}

const todayISO = (now = new Date()): string => now.toISOString().slice(0, 10);

// ── Reads ─────────────────────────────────────────────────────────────────

export const INCLUDE = {
  items: { orderBy: { sortOrder: 'asc' } },
  workSections: {
    orderBy: { sortOrder: 'asc' },
    include: { items: { orderBy: { sortOrder: 'asc' } } },
  },
} as const;

type Row = any;

/** Rows the caller may see. LedgerLens: every member sees all the firm's quotations (RLS keeps firms apart). */
export async function quotationScopeWhere(session: Session, scope: Scope): Promise<Record<string, unknown>> {
  if (scope === 'organisation' || scope === 'department') return {};
  const ids = await assignedClientIds(session, scope);
  return ids === 'ALL' ? {} : { OR: [{ preparedById: session.userId }, { clientId: { in: ids } }] };
}

export interface QuotationFilters {
  status?: string;
  clientId?: string;
  leadId?: string;
  dateFrom?: string;
  dateTo?: string;
  q?: string;
  limit?: number;
  offset?: number;
}

function itemToApi(i: Row) {
  return {
    id: i.id,
    service_id: i.serviceId,
    description: i.description,
    quantity_centi: i.quantityCenti,
    unit_rate_paise: i.unitRatePaise,
    discount_percent: i.discountPercent,
    gst_rate_percent: i.gstRatePercent,
    frequency: i.frequency,
    category: i.category,
    detail: i.detail,
    sac_code: i.sacCode,
    amount_paise: i.amountPaise,
    tax_paise: i.taxPaise,
    sort_order: i.sortOrder,
  };
}

const blank = (v: string | null | undefined) => (v && v.trim() ? v : null);

export function quotationToApi(q: Row, now = new Date()) {
  const today = todayISO(now);
  const c: ClientRef | null = q.client ?? null;
  return {
    id: q.id,
    organisation_id: q.organisationId,
    quotation_code: q.quotationCode,

    lead_id: q.leadId,
    client_id: q.clientId,
    party_name: c?.companyName ?? null,
    party_kind: q.clientId ? 'client' : q.leadId ? 'lead' : null,
    party_email: c ? blank(c.email) : null,
    party_contact_number: c ? blank(c.contactNumber) : null,
    party_gstin: c?.gstin ?? null,
    party_address: c?.address ?? null,
    for_client: null,
    billed_organization: null,

    subject: q.subject,
    quote_date: q.quoteDate,
    valid_until: q.validUntil,
    status: effectiveStatus(q, today),
    stored_status: q.status,
    is_expired: effectiveStatus(q, today) === 'expired',
    is_editable: q.status === 'draft',

    place_of_supply: q.placeOfSupply,
    is_inter_state: q.isInterState,
    gst_applicable: q.gstApplicable,

    subtotal_paise: q.subtotalPaise,
    discount_paise: q.discountPaise,
    taxable_paise: q.taxablePaise,
    cgst_paise: q.cgstPaise,
    sgst_paise: q.sgstPaise,
    igst_paise: q.igstPaise,
    total_paise: q.totalPaise,

    notes: q.notes,
    terms: q.terms,

    prepared_by_id: q.preparedById,
    prepared_by: null,

    sent_at: q.sentAt?.toISOString() ?? null,
    accepted_at: q.acceptedAt?.toISOString() ?? null,
    rejected_at: q.rejectedAt?.toISOString() ?? null,
    rejection_reason: q.rejectionReason,
    converted_task_id: q.convertedTaskId,
    converted_at: q.convertedAt?.toISOString() ?? null,

    template_id: q.templateId,
    introduction: q.introduction,
    closing_text: q.closingText,
    prepared_by_name: q.preparedByName,
    prepared_by_designation: q.preparedByDesignation,
    layout_config: q.layoutConfig ?? null,
    block_config: q.blockConfig ?? null,
    client_snapshot: q.clientSnapshot ?? null,

    items: (q.items ?? []).map(itemToApi),
    work_sections: (q.workSections ?? []).map((w: Row) => ({
      id: w.id,
      sort_order: w.sortOrder,
      title: w.title,
      description: w.description,
      items: (w.items ?? []).map((it: Row) => ({ id: it.id, sort_order: it.sortOrder, content: it.content })),
    })),

    created_at: q.createdAt.toISOString(),
    updated_at: q.updatedAt.toISOString(),
    created_by: q.createdBy,
    updated_by: q.updatedBy,
  };
}

async function serialise(rows: Row[], now = new Date()) {
  await attachParties(rows);
  return rows.map((r) => quotationToApi(r, now));
}

// ── Writes ────────────────────────────────────────────────────────────────

export interface ItemInput {
  serviceId?: string | null;
  description: string;
  quantityCenti: number;
  unitRatePaise: number;
  discountPercent: number;
  gstRatePercent: number;
  frequency?: string | null;
  category?: string | null;
  detail?: string | null;
  sacCode?: string | null;
}

export interface WorkSectionInput {
  title: string;
  description?: string | null;
  items: string[];
}

export interface QuotationInput {
  leadId?: string | null;
  clientId?: string | null;
  subject: string;
  quoteDate: string;
  validUntil: string;
  placeOfSupply?: string | null;
  isInterState?: boolean;
  /** False = without GST: every line forced to 0%. Undefined on update = keep. */
  gstApplicable?: boolean;
  discountPaise?: number;
  notes?: string | null;
  terms?: string | null;
  items: ItemInput[];
  templateId?: string | null;
  introduction?: string | null;
  closingText?: string | null;
  preparedByName?: string | null;
  preparedByDesignation?: string | null;
  layoutConfig?: unknown;
  blockConfig?: unknown;
  clientSnapshot?: unknown;
  workSections?: WorkSectionInput[];
}

/** The tax split follows the place of supply against the firm's GSTIN (Settings) when both are known. */
async function withDerivedSplit(input: QuotationInput): Promise<QuotationInput> {
  return { ...input, isInterState: resolveInterState(input.placeOfSupply, await firmGstin(), input.isInterState) };
}

/** Without GST, every line is 0% — enforced here, never trusted from the builder. */
function withGstMode(input: QuotationInput, gstApplicable: boolean): QuotationInput {
  return gstApplicable ? input : { ...input, items: input.items.map((i) => ({ ...i, gstRatePercent: 0 })) };
}

/** The document fields. JSON columns are left alone when there is no value (clearing = send an empty object). */
function documentData(input: QuotationInput) {
  const json: Record<string, unknown> = {};
  if (input.layoutConfig != null) json.layoutConfig = input.layoutConfig;
  if (input.blockConfig != null) json.blockConfig = input.blockConfig;
  if (input.clientSnapshot != null) json.clientSnapshot = input.clientSnapshot;
  return {
    ...(input.templateId ? { templateId: input.templateId } : {}),
    introduction: input.introduction ?? null,
    closingText: input.closingText ?? null,
    preparedByName: input.preparedByName ?? null,
    preparedByDesignation: input.preparedByDesignation ?? null,
    ...json,
  };
}

/** Exactly one party, and the caller must be allowed to see it. */
async function assertParty(session: Session, scope: Scope, input: { leadId?: string | null; clientId?: string | null }) {
  const hasLead = !!input.leadId;
  const hasClient = !!input.clientId;
  if (hasLead === hasClient) {
    throw ApiError.badRequest('A quotation belongs to exactly one party — choose a client or a lead, not both.');
  }
  if (hasClient) await assertCanSeeClient(session, scope, input.clientId!);
  else await assertCanSeeLead(session, scope, input.leadId!);
}

function toLineInputs(items: ItemInput[]): LineInput[] {
  return items.map((i) => ({
    quantityCenti: i.quantityCenti,
    unitRatePaise: i.unitRatePaise,
    discountPercent: i.discountPercent,
    gstRatePercent: i.gstRatePercent,
  }));
}

function assertDates(quoteDate: string, validUntil: string) {
  if (validUntil < quoteDate) {
    throw ApiError.badRequest('The validity date cannot fall before the quotation date.');
  }
}

async function loadOrThrow(id: string, where: Record<string, unknown>): Promise<Row> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw ApiError.notFound('Quotation not found.');
  const row = await prisma.quotation.findFirst({ where: { id, deletedAt: null, ...where }, include: INCLUDE });
  // Not-found and not-yours are answered identically.
  if (!row) throw ApiError.notFound('Quotation not found.');
  await attachParties([row]);
  return row;
}

/** Writes the lines and the work sections of a quotation (no nested writes in the data layer). */
async function writeChildren(quotationId: string, input: QuotationInput, totals: ReturnType<typeof computeTotals>) {
  if (input.items.length) {
    await prisma.quotationItem.createMany({
      data: input.items.map((i, idx) => ({
        quotationId,
        serviceId: i.serviceId ?? null,
        description: i.description,
        quantityCenti: i.quantityCenti,
        unitRatePaise: i.unitRatePaise,
        discountPercent: i.discountPercent,
        gstRatePercent: i.gstRatePercent,
        frequency: i.frequency ?? null,
        category: i.category ?? null,
        detail: i.detail ?? null,
        sacCode: i.sacCode ?? null,
        amountPaise: totals.lines[idx].amountPaise,
        taxPaise: totals.lines[idx].taxPaise,
        sortOrder: idx,
      })),
    });
  }
  const sections = input.workSections ?? [];
  for (let i = 0; i < sections.length; i++) {
    const w = sections[i];
    const s = await prisma.quotationWorkSection.create({
      data: { quotationId, sortOrder: i, title: w.title, description: w.description ?? null },
    });
    if (w.items.length) {
      await prisma.quotationWorkItem.createMany({ data: w.items.map((content, n) => ({ sectionId: s.id, sortOrder: n, content })) });
    }
  }
}

/** The two templates that exist. Seeded on first read; a firm's own template is never overwritten. */
const SEED_TEMPLATES = [
  {
    slug: 'compliance',
    name: 'Compliance Quotation',
    description: 'Professional-fee proposal: client particulars, a fee table by frequency, and Nature of Work sections. No tax table.',
    sortOrder: 0,
    configuration: {
      pricing: 'professional-fees',
      blocks: [
        'company_header', 'quotation_title', 'quotation_meta', 'client_information',
        'subject', 'introduction', 'fee_table', 'nature_of_work', 'terms',
        'payment_details', 'notes', 'closing',
      ],
    },
  },
  {
    slug: 'gst-line-item',
    name: 'GST Line-item Quotation',
    description: 'Priced lines with quantity, rate and GST, totalled into CGST/SGST or IGST.',
    sortOrder: 1,
    configuration: { pricing: 'gst-line-item' },
  },
];

export const QuotationService = {
  async templates() {
    if ((await prisma.quotationTemplate.count()) === 0) {
      for (const t of SEED_TEMPLATES) await prisma.quotationTemplate.create({ data: { ...t } });
    }
    const rows = await prisma.quotationTemplate.findMany({
      where: { deletedAt: null, active: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    return {
      items: rows.map((t: Row) => ({ id: t.slug, name: t.name, description: t.description, configuration: t.configuration ?? null })),
    };
  },

  async list(session: Session, scope: Scope, f: QuotationFilters) {
    const where: Record<string, unknown> = { deletedAt: null, ...(await quotationScopeWhere(session, scope)) };
    const and: Record<string, unknown>[] = [];

    const today = todayISO();
    if (f.status === 'expired') and.push({ status: 'sent', validUntil: { lt: today } });
    else if (f.status === 'sent') and.push({ status: 'sent', validUntil: { gte: today } });
    else if (f.status) and.push({ status: f.status });

    if (f.clientId) and.push({ clientId: f.clientId });
    if (f.leadId) and.push({ leadId: f.leadId });
    if (f.dateFrom) and.push({ quoteDate: { gte: f.dateFrom } });
    if (f.dateTo) and.push({ quoteDate: { lte: f.dateTo } });
    if (f.q) {
      const ids = await clientIdsMatching(f.q);
      and.push({
        OR: [
          { quotationCode: { contains: f.q, mode: 'insensitive' } },
          { subject: { contains: f.q, mode: 'insensitive' } },
          ...(ids.length ? [{ clientId: { in: ids } }] : []),
        ],
      });
    }
    if (and.length) where.AND = and;

    const rows = await prisma.quotation.findMany({
      where,
      include: INCLUDE,
      orderBy: [{ quoteDate: 'desc' }, { createdAt: 'desc' }],
      take: Math.min(f.limit ?? 50, 200),
      skip: f.offset ?? 0,
    });
    const total = await prisma.quotation.count({ where });
    return { items: await serialise(rows), total };
  },

  /** Counts for the list header. */
  async summary(session: Session, scope: Scope) {
    const where = { deletedAt: null, ...(await quotationScopeWhere(session, scope)) };
    const today = todayISO();
    const draft = await prisma.quotation.count({ where: { ...where, status: 'draft' } });
    const sent = await prisma.quotation.count({ where: { ...where, status: 'sent', validUntil: { gte: today } } });
    const expired = await prisma.quotation.count({ where: { ...where, status: 'sent', validUntil: { lt: today } } });
    const accepted = await prisma.quotation.count({ where: { ...where, status: 'accepted' } });
    const rejected = await prisma.quotation.count({ where: { ...where, status: 'rejected' } });
    const acceptedValue = await prisma.quotation.aggregate({ where: { ...where, status: 'accepted' }, _sum: { totalPaise: true } });
    return { draft, sent, expired, accepted, rejected, accepted_value_paise: Number(acceptedValue._sum?.totalPaise ?? 0) };
  },

  async get(session: Session, scope: Scope, id: string) {
    return quotationToApi(await loadOrThrow(id, await quotationScopeWhere(session, scope)));
  },

  /** The row as the PDF reads it (client attached). */
  async row(session: Session, scope: Scope, id: string): Promise<Row> {
    return loadOrThrow(id, await quotationScopeWhere(session, scope));
  },

  async create(session: Session, scope: Scope, input: QuotationInput) {
    const gstApplicable = input.gstApplicable ?? true;
    input = withGstMode(await withDerivedSplit(input), gstApplicable);
    await assertParty(session, scope, input);
    assertDates(input.quoteDate, input.validUntil);
    if (input.items.length === 0) throw ApiError.badRequest('A quotation needs at least one line.');

    const totals = computeTotals(toLineInputs(input.items), { discountPaise: input.discountPaise, isInterState: input.isInterState });

    const id = await prisma.$transaction(async (tx) => {
      const code = await nextQuotationCode(tx, Number(input.quoteDate.slice(0, 4)), input.quoteDate);
      const row = await tx.quotation.create({
        data: {
          quotationCode: code,
          leadId: input.leadId ?? null,
          clientId: input.clientId ?? null,
          subject: input.subject,
          quoteDate: input.quoteDate,
          validUntil: input.validUntil,
          status: 'draft',
          placeOfSupply: input.placeOfSupply ?? null,
          isInterState: input.isInterState ?? false,
          gstApplicable,
          subtotalPaise: totals.subtotalPaise,
          discountPaise: totals.discountPaise,
          taxablePaise: totals.taxablePaise,
          cgstPaise: totals.cgstPaise,
          sgstPaise: totals.sgstPaise,
          igstPaise: totals.igstPaise,
          totalPaise: totals.totalPaise,
          notes: input.notes ?? null,
          terms: input.terms ?? null,
          ...documentData(input),
          preparedById: session.userId,
          createdBy: session.userId,
          updatedBy: session.userId,
        },
      });
      await writeChildren(row.id, input, totals);
      return row.id as string;
    });
    return quotationToApi(await loadOrThrow(id, {}));
  },

  /** Replace a DRAFT's contents. Items and sections are replaced wholesale rather than diffed. */
  async update(session: Session, scope: Scope, id: string, input: QuotationInput) {
    input = await withDerivedSplit(input);
    const existing = await loadOrThrow(id, await quotationScopeWhere(session, scope));
    if (existing.status !== 'draft') {
      throw ApiError.badRequest(`A ${existing.status} quotation cannot be edited. Revise it instead.`);
    }
    await assertParty(session, scope, input);
    assertDates(input.quoteDate, input.validUntil);
    if (input.items.length === 0) throw ApiError.badRequest('A quotation needs at least one line.');
    const gstApplicable = input.gstApplicable ?? existing.gstApplicable;
    input = withGstMode(input, gstApplicable);

    const totals = computeTotals(toLineInputs(input.items), { discountPaise: input.discountPaise, isInterState: input.isInterState });

    await prisma.$transaction(async (tx) => {
      await tx.quotationItem.deleteMany({ where: { quotationId: id } });
      // The bullets go with their sections by cascade.
      await tx.quotationWorkSection.deleteMany({ where: { quotationId: id } });
      await tx.quotation.update({
        where: { id },
        data: {
          leadId: input.leadId ?? null,
          clientId: input.clientId ?? null,
          subject: input.subject,
          quoteDate: input.quoteDate,
          validUntil: input.validUntil,
          placeOfSupply: input.placeOfSupply ?? null,
          isInterState: input.isInterState ?? false,
          gstApplicable,
          subtotalPaise: totals.subtotalPaise,
          discountPaise: totals.discountPaise,
          taxablePaise: totals.taxablePaise,
          cgstPaise: totals.cgstPaise,
          sgstPaise: totals.sgstPaise,
          igstPaise: totals.igstPaise,
          totalPaise: totals.totalPaise,
          notes: input.notes ?? null,
          terms: input.terms ?? null,
          ...documentData(input),
          updatedBy: session.userId,
        },
      });
      await writeChildren(id, input, totals);
    });
    return quotationToApi(await loadOrThrow(id, {}));
  },

  /** Move along the status machine. Timestamps come from the server clock. */
  async transition(session: Session, scope: Scope, id: string, to: QuotationStatus, opts: { reason?: string | null } = {}) {
    const existing = await loadOrThrow(id, await quotationScopeWhere(session, scope));
    const from = existing.status as QuotationStatus;
    if (!TRANSITIONS[from]?.includes(to)) {
      throw ApiError.badRequest(`A ${from} quotation cannot become ${to}.`);
    }
    if (to === 'sent' && existing.items.length === 0) {
      throw ApiError.badRequest('An empty quotation cannot be sent.');
    }
    if (to === 'rejected' && !opts.reason?.trim()) {
      throw ApiError.badRequest('Record why the quotation was rejected.');
    }
    const now = new Date();
    await prisma.quotation.update({
      where: { id },
      data: {
        status: to,
        sentAt: to === 'sent' ? now : existing.sentAt,
        acceptedAt: to === 'accepted' ? now : existing.acceptedAt,
        rejectedAt: to === 'rejected' ? now : existing.rejectedAt,
        rejectionReason: to === 'rejected' ? opts.reason!.trim() : existing.rejectionReason,
        updatedBy: session.userId,
      },
    });
    return quotationToApi(await loadOrThrow(id, {}));
  },

  /** Copy a quotation into a fresh draft — how a sent quotation is "edited". */
  async revise(session: Session, scope: Scope, id: string) {
    const src = await loadOrThrow(id, await quotationScopeWhere(session, scope));
    return this.create(session, scope, {
      leadId: src.leadId,
      clientId: src.clientId,
      subject: src.subject,
      quoteDate: todayISO(),
      validUntil: src.validUntil < todayISO() ? todayISO() : src.validUntil,
      placeOfSupply: src.placeOfSupply,
      isInterState: src.isInterState,
      gstApplicable: src.gstApplicable,
      discountPaise: src.discountPaise,
      notes: src.notes,
      terms: src.terms,
      items: src.items.map((i: Row) => ({
        serviceId: i.serviceId,
        description: i.description,
        quantityCenti: i.quantityCenti,
        unitRatePaise: i.unitRatePaise,
        discountPercent: i.discountPercent,
        gstRatePercent: i.gstRatePercent,
        frequency: i.frequency,
        category: i.category,
        detail: i.detail,
        sacCode: i.sacCode,
      })),
      templateId: src.templateId,
      introduction: src.introduction,
      closingText: src.closingText,
      preparedByName: src.preparedByName,
      preparedByDesignation: src.preparedByDesignation,
      layoutConfig: src.layoutConfig ?? undefined,
      blockConfig: src.blockConfig ?? undefined,
      clientSnapshot: src.clientSnapshot ?? undefined,
      workSections: src.workSections.map((w: Row) => ({
        title: w.title,
        description: w.description,
        items: w.items.map((it: Row) => it.content),
      })),
    });
  },

  /** Soft delete, drafts only — a sent quotation is a record of what was said. */
  async remove(session: Session, scope: Scope, id: string) {
    const existing = await loadOrThrow(id, await quotationScopeWhere(session, scope));
    if (existing.status !== 'draft') {
      throw ApiError.badRequest('Only a draft can be deleted. A sent quotation is part of the record.');
    }
    await prisma.quotation.update({ where: { id }, data: { deletedAt: new Date(), updatedBy: session.userId } });
  },
};
