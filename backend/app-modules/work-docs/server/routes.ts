/**
 * Every Document formats route, on one router (paths relative to /api/work-docs):
 *   /clients                 the firm's clients, for the party pickers
 *   /workstation-docs/*      statutory documents (AuditOS modules/docs)
 *   /quotations/*            quotations (AuditOS modules/quotation)
 *   /engagement-letters/*    engagement letters (AuditOS modules/engagement)
 *   /service-master/*        the firm's standard services (AuditOS modules/service-master)
 *   /letterhead/*            the firm's letterhead, printed on every document
 * (/me and /fonts/* are answered by the route handler itself.)
 */
import { z } from 'zod';
import { Router } from '../../data-entry/server/lib/router';
import { handler, ok } from '../../data-entry/server/lib/http';
import { requireSession, requireWorkstation } from './lib/auth';
import { listClientsApi } from './lib/parties';
import { registerDocsRoutes } from './docs/routes';
import { registerQuotationRoutes } from './quotation/routes';
import { registerEngagementRoutes } from './engagement/routes';
import { registerServiceMasterRoutes } from './service-master/routes';
import { registerLetterheadRoutes } from './letterhead/routes';

export const workDocsRouter = new Router();

workDocsRouter.get(
  '/clients',
  handler(async (req, res) => {
    const session = requireSession(req);
    requireWorkstation(session, 'workstation.doc.read');
    const q = z.object({ q: z.string().optional() }).parse(req.query);
    ok(res, await listClientsApi(q.q?.trim() || undefined));
  }),
);

registerDocsRoutes(workDocsRouter);
registerQuotationRoutes(workDocsRouter);
registerEngagementRoutes(workDocsRouter);
registerServiceMasterRoutes(workDocsRouter);
registerLetterheadRoutes(workDocsRouter);
