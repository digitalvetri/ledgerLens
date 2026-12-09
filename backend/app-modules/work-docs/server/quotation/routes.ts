import { z } from 'zod';
import type { Router } from '../../../data-entry/server/lib/router';
import { ApiError, handler, noContent, ok } from '../../../data-entry/server/lib/http';
import { writeAudit } from '../../../data-entry/server/lib/audit';
import { can, requireSession, requireWorkstation, type Session } from '../lib/auth';
import { mount } from '../lib/mount';
import { QuotationService, type ItemInput } from './service';
import { GST_RATES } from './totals';
import { formBool, placeOfSupplySchema } from './supply';
import { streamQuotationPdf } from './pdf';
import { loadFirmLetterhead } from '../letterhead/service';

/**
 * Quotation HTTP surface — /api/work-docs/quotations (AuditOS /api/quotations).
 *
 * authenticate → require the permission → Zod validate → service. NOTHING in a request body carries a total,
 * a tax figure or a timestamp: totals are recomputed from the lines on every write, the clock is the server's.
 *
 * Not ported: convert-to-invoice / convert-to-task (LedgerLens has no invoices or tasks module) and the
 * accept/reject notifications (no employees to notify). The PDF is served to signed-in members only.
 */
const ISO_DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');

function parse<T extends z.ZodTypeAny>(schema: T, data: unknown, message: string): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) {
    throw ApiError.badRequest(message, r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  }
  return r.data;
}

function requireManage(session: Session) {
  if (!can(session, 'workstation.quotation.manage', 'self')) {
    throw ApiError.forbidden('You do not have permission to manage quotations.');
  }
}

const itemSchema = z.object({
  service_id: z.string().nullish(),
  description: z.string().trim().min(1, 'Describe the line.').max(500),
  /* Hundredths, so 2.5 units arrives as 250 and no float touches the wire. */
  quantity_centi: z.coerce.number().int().positive().max(1_000_000).default(100),
  unit_rate_paise: z.coerce.number().int().nonnegative().max(1_000_000_000),
  discount_percent: z.coerce.number().int().min(0).max(100).default(0),
  gst_rate_percent: z.coerce
    .number()
    .int()
    .refine((v) => (GST_RATES as readonly number[]).includes(v), { message: `GST rate must be one of ${GST_RATES.join(', ')}.` })
    .default(18),
  frequency: z.string().trim().max(60).nullish(),
  category: z.string().trim().max(80).nullish(),
  detail: z.string().trim().max(2000).nullish(),
  sac_code: z.string().trim().regex(/^\d{4,8}$/, 'SAC/HSN is 4 to 8 digits.').nullish().or(z.literal('')),
});

const workSectionSchema = z.object({
  title: z.string().trim().min(1, 'Name the work section.').max(150),
  description: z.string().trim().max(2000).nullish(),
  items: z.array(z.string().trim().min(1).max(500)).max(50).default([]),
});

const bodySchema = z.object({
  lead_id: z.string().nullish(),
  client_id: z.string().nullish(),
  subject: z.string().trim().min(1, 'Give the quotation a subject.').max(200),
  quote_date: ISO_DATE,
  valid_until: ISO_DATE,
  place_of_supply: placeOfSupplySchema,
  is_inter_state: formBool.default(false),
  gst_applicable: z.boolean().optional(),
  discount_paise: z.coerce.number().int().nonnegative().max(1_000_000_000).default(0),
  notes: z.string().trim().max(2000).nullish(),
  terms: z.string().trim().max(4000).nullish(),
  items: z.array(itemSchema).min(1, 'A quotation needs at least one line.').max(100),
  template_id: z.string().trim().max(60).nullish(),
  introduction: z.string().trim().max(4000).nullish(),
  closing_text: z.string().trim().max(1000).nullish(),
  prepared_by_name: z.string().trim().max(120).nullish(),
  prepared_by_designation: z.string().trim().max(120).nullish(),
  /* The builder's own shapes; stored verbatim. */
  layout_config: z.record(z.string(), z.unknown()).nullish(),
  block_config: z.array(z.record(z.string(), z.unknown())).nullish(),
  client_snapshot: z.record(z.string(), z.unknown()).nullish(),
  work_sections: z.array(workSectionSchema).max(30).default([]),
});

function toInput(b: z.infer<typeof bodySchema>) {
  return {
    leadId: b.lead_id ?? null,
    clientId: b.client_id ?? null,
    subject: b.subject,
    quoteDate: b.quote_date,
    validUntil: b.valid_until,
    placeOfSupply: b.place_of_supply ?? null,
    isInterState: b.is_inter_state,
    gstApplicable: b.gst_applicable,
    discountPaise: b.discount_paise,
    notes: b.notes ?? null,
    terms: b.terms ?? null,
    items: b.items.map(
      (i): ItemInput => ({
        serviceId: i.service_id ?? null,
        description: i.description,
        quantityCenti: i.quantity_centi,
        unitRatePaise: i.unit_rate_paise,
        discountPercent: i.discount_percent,
        gstRatePercent: i.gst_rate_percent,
        frequency: i.frequency ?? null,
        category: i.category ?? null,
        detail: i.detail ?? null,
        sacCode: i.sac_code || null,
      }),
    ),
    templateId: b.template_id ?? null,
    introduction: b.introduction ?? null,
    closingText: b.closing_text ?? null,
    preparedByName: b.prepared_by_name ?? null,
    preparedByDesignation: b.prepared_by_designation ?? null,
    layoutConfig: b.layout_config ?? null,
    blockConfig: b.block_config ?? null,
    clientSnapshot: b.client_snapshot ?? null,
    workSections: b.work_sections.map((w) => ({ title: w.title, description: w.description ?? null, items: w.items })),
  };
}

export function registerQuotationRoutes(router: Router): void {
  const r = mount(router, '/quotations');

  // ── Read ────────────────────────────────────────────────────────────────
  r.get(
    '/',
    handler(async (req, res) => {
      const session = requireSession(req);
      const scope = requireWorkstation(session, 'workstation.quotation.read');
      const q = parse(
        z.object({
          status: z.string().optional(),
          client_id: z.string().optional(),
          lead_id: z.string().optional(),
          date_from: ISO_DATE.optional(),
          date_to: ISO_DATE.optional(),
          q: z.string().optional(),
          limit: z.coerce.number().int().positive().optional(),
          offset: z.coerce.number().int().nonnegative().optional(),
        }),
        req.query,
        'Invalid quotation filter.',
      );
      ok(
        res,
        await QuotationService.list(session, scope, {
          status: q.status, clientId: q.client_id, leadId: q.lead_id, dateFrom: q.date_from, dateTo: q.date_to, q: q.q, limit: q.limit, offset: q.offset,
        }),
      );
    }),
  );

  /** The templates a quotation can be built from. Seeded on first read. */
  r.get(
    '/templates',
    handler(async (req, res) => {
      const session = requireSession(req);
      requireWorkstation(session, 'workstation.quotation.read');
      ok(res, await QuotationService.templates());
    }),
  );

  r.get(
    '/summary',
    handler(async (req, res) => {
      const session = requireSession(req);
      const scope = requireWorkstation(session, 'workstation.quotation.read');
      ok(res, await QuotationService.summary(session, scope));
    }),
  );

  r.get(
    '/:id',
    handler(async (req, res) => {
      const session = requireSession(req);
      const scope = requireWorkstation(session, 'workstation.quotation.read');
      ok(res, await QuotationService.get(session, scope, req.params.id));
    }),
  );

  // ── Write ───────────────────────────────────────────────────────────────
  r.post(
    '/',
    handler(async (req, res) => {
      const session = requireSession(req);
      const scope = requireWorkstation(session, 'workstation.quotation.manage');
      requireManage(session);
      const body = parse(bodySchema, req.body, 'Invalid quotation.');
      const q = await QuotationService.create(session, scope, toInput(body));
      await writeAudit({ actorUserId: session.userId, action: 'quotation.created', entityType: 'Quotation', entityId: q.id, after: { code: q.quotation_code }, req });
      ok(res, q, 201);
    }),
  );

  r.put(
    '/:id',
    handler(async (req, res) => {
      const session = requireSession(req);
      const scope = requireWorkstation(session, 'workstation.quotation.manage');
      requireManage(session);
      const body = parse(bodySchema, req.body, 'Invalid quotation.');
      ok(res, await QuotationService.update(session, scope, req.params.id, toInput(body)));
    }),
  );

  /** Draft → sent. Stamped with the server clock. */
  r.post(
    '/:id/send',
    handler(async (req, res) => {
      const session = requireSession(req);
      const scope = requireWorkstation(session, 'workstation.quotation.manage');
      requireManage(session);
      ok(res, await QuotationService.transition(session, scope, req.params.id, 'sent'));
    }),
  );

  /** Sent → accepted / rejected: the OUTCOME, behind its own permission. */
  r.post(
    '/:id/accept',
    handler(async (req, res) => {
      const session = requireSession(req);
      const scope = requireWorkstation(session, 'workstation.quotation.approve');
      ok(res, await QuotationService.transition(session, scope, req.params.id, 'accepted'));
    }),
  );

  r.post(
    '/:id/reject',
    handler(async (req, res) => {
      const session = requireSession(req);
      const scope = requireWorkstation(session, 'workstation.quotation.approve');
      const body = parse(z.object({ reason: z.string().trim().min(1, 'Record why it was rejected.').max(500) }), req.body, 'Invalid rejection.');
      ok(res, await QuotationService.transition(session, scope, req.params.id, 'rejected', { reason: body.reason }));
    }),
  );

  /** Copy into a fresh draft — how a sent quotation gets "edited". */
  r.post(
    '/:id/revise',
    handler(async (req, res) => {
      const session = requireSession(req);
      const scope = requireWorkstation(session, 'workstation.quotation.manage');
      requireManage(session);
      ok(res, await QuotationService.revise(session, scope, req.params.id), 201);
    }),
  );

  /** The PDF address (signed-in members only; the link expires with the session). */
  r.get(
    '/:id/pdf-url',
    handler(async (req, res) => {
      const session = requireSession(req);
      const scope = requireWorkstation(session, 'workstation.quotation.read');
      const q = await QuotationService.get(session, scope, req.params.id);
      ok(res, { url: `/api/work-docs/quotations/${q.id}/pdf`, expires_at: new Date(Date.now() + 15 * 60_000).toISOString() });
    }),
  );

  r.get(
    '/:id/pdf',
    handler(async (req, res) => {
      const session = requireSession(req);
      const scope = requireWorkstation(session, 'workstation.quotation.read');
      const row = await QuotationService.row(session, scope, req.params.id);
      await streamQuotationPdf(res, row, await loadFirmLetterhead(session.firmId));
    }),
  );

  r.delete(
    '/:id',
    handler(async (req, res) => {
      const session = requireSession(req);
      const scope = requireWorkstation(session, 'workstation.quotation.manage');
      requireManage(session);
      await QuotationService.remove(session, scope, req.params.id);
      noContent(res);
    }),
  );
}
