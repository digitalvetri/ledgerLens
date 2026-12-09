/**
 * /letterhead — the firm's letterhead (Document formats → Letterhead).
 *
 *   GET    /letterhead         the letterhead (created as the demo on first read)   every member
 *   PUT    /letterhead         replace the text lines                                admin / owner
 *   POST   /letterhead/logo    { data_url } PNG / JPG, at most 500 KB                admin / owner
 *   DELETE /letterhead/logo    remove the logo                                       admin / owner
 *   GET    /letterhead/logo    the logo image                                        every member
 *
 * Editing follows the service-master rule: the firm's own stationery is a partner's call.
 */
import { z } from 'zod';
import type { Router } from '../../../data-entry/server/lib/router';
import { ApiError, handler, ok } from '../../../data-entry/server/lib/http';
import { writeAudit } from '../../../data-entry/server/lib/audit';
import { can, requireSession, requireWorkstation, type Session } from '../lib/auth';
import { decodeLogo, getLetterhead, letterheadToApi, setLogo, updateLetterhead } from './service';

function requireFirmEdit(session: Session) {
  if (!can(session, 'workstation.engagement.manage', 'organisation')) {
    throw ApiError.forbidden('Only a partner can change the letterhead.');
  }
}

const line = (max: number) => z.string().trim().max(max).default('');
const bodySchema = z.object({
  firm_name: z.string().trim().min(1, 'Give the firm name.').max(160),
  tagline: line(160),
  address_line1: line(200),
  address_line2: line(200),
  city: line(80),
  state: line(80),
  pin: line(20),
  phone: line(80),
  email: line(160),
  website: line(160),
  gstin: line(40),
  pan: line(20),
});

export function registerLetterheadRoutes(router: Router): void {
  router.get('/letterhead', handler(async (req, res) => {
    const session = requireSession(req);
    requireWorkstation(session, 'workstation.doc.read');
    ok(res, letterheadToApi(await getLetterhead(session.firmId)));
  }));

  router.put('/letterhead', handler(async (req, res) => {
    const session = requireSession(req);
    requireFirmEdit(session);
    const r = bodySchema.safeParse(req.body ?? {});
    if (!r.success) throw ApiError.badRequest('Check the letterhead.', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
    const b = r.data;
    const before = letterheadToApi(await getLetterhead(session.firmId));
    const row = await updateLetterhead(session.firmId, session.userId, {
      firmName: b.firm_name, tagline: b.tagline, addressLine1: b.address_line1, addressLine2: b.address_line2, city: b.city,
      state: b.state, pin: b.pin, phone: b.phone, email: b.email, website: b.website, gstin: b.gstin, pan: b.pan,
    });
    const after = letterheadToApi(row);
    await writeAudit({ actorUserId: session.userId, action: 'letterhead.update', entityType: 'Letterhead', entityId: row.id, before, after, req });
    ok(res, after);
  }));

  router.post('/letterhead/logo', handler(async (req, res) => {
    const session = requireSession(req);
    requireFirmEdit(session);
    const dataUrl = (req.body as { data_url?: unknown } | undefined)?.data_url;
    if (typeof dataUrl !== 'string' || !dataUrl) throw ApiError.badRequest('Choose an image to upload.');
    const row = await setLogo(session.firmId, session.userId, decodeLogo(dataUrl));
    await writeAudit({ actorUserId: session.userId, action: 'letterhead.logo', entityType: 'Letterhead', entityId: row.id, req });
    ok(res, letterheadToApi(row));
  }));

  router.delete('/letterhead/logo', handler(async (req, res) => {
    const session = requireSession(req);
    requireFirmEdit(session);
    const row = await setLogo(session.firmId, session.userId, null);
    await writeAudit({ actorUserId: session.userId, action: 'letterhead.logo_remove', entityType: 'Letterhead', entityId: row.id, req });
    ok(res, letterheadToApi(row));
  }));

  router.get('/letterhead/logo', handler(async (req, res) => {
    const session = requireSession(req);
    requireWorkstation(session, 'workstation.doc.read');
    const row = await getLetterhead(session.firmId);
    if (!row.logo || !row.logo.length) throw ApiError.notFound('No logo.');
    res.setHeader('content-type', row.logoMime ?? 'image/png');
    res.setHeader('cache-control', req.query.v ? 'private, max-age=31536000, immutable' : 'private, no-cache');
    res.send(Buffer.from(row.logo));
  }));
}
