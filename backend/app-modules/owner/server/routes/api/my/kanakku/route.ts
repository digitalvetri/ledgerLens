import { route } from '../../../../../../shared/server/context';
import { actionSchema, kanakkuAction, ownerKanakku } from '../../../../kanakku';
import { apiOwner } from '../../../../owner';

/** User login: the Kanakku card, and its buttons (get data now, disconnect, right business…). */
export const GET = route(async () => Response.json({ kanakku: await ownerKanakku(await apiOwner('manage_settings')) }));
export const POST = route(async (req: Request) => {
  const o = await apiOwner('manage_settings');
  const note = await kanakkuAction(o, actionSchema.parse(await req.json()).action);
  return Response.json({ note, kanakku: await ownerKanakku(o) });
});
