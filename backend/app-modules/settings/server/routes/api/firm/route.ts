import { z } from 'zod';
import { eq, firms } from '@ledgerlens/db';
import { audit } from '@ledgerlens/server';
import { apiFirm, route } from '../../../../../shared/server/context';

const schema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  gstin: z.string().trim().toUpperCase().regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/).nullable().optional().or(z.literal('')),
  settings: z
    .object({
      auto_approve_threshold: z.number().min(0.8).max(0.99),
      max_amount_paise: z.number().int().min(100).max(10_00_00_000_00),
      react_on_capture: z.boolean(),
      retention_months: z.union([z.literal(6), z.literal(12), z.literal(24), z.literal(84)]),
      include_group_link_in_exports: z.boolean(),
      enforce_2fa: z.boolean(),
      ask_presets: z.array(z.string().trim().min(2).max(300)).min(1).max(8),
    })
    .partial()
    .optional(),
});

export const PATCH = route(async (req: Request) => {
  const c = await apiFirm('manage_settings');
  const b = schema.parse(await req.json());
  await c.db(async (tx) => {
    const settings = b.settings ? { ...c.firm.settings, ...b.settings } : undefined;
    await tx
      .update(firms)
      .set({ ...(b.name ? { name: b.name } : {}), ...(b.gstin !== undefined ? { gstin: b.gstin || null } : {}), ...(settings ? { settings } : {}) })
      .where(eq(firms.id, c.firmId));
    await audit(tx, { firmId: c.firmId, actorUserId: c.user.id, action: 'settings.update', entity: 'firm', entityId: c.firmId, meta: { changed: { ...b, settings: b.settings ? Object.keys(b.settings) : undefined } } });
  });
  return Response.json({ ok: true });
});
