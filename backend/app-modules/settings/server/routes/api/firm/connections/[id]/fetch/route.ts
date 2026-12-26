import { z } from 'zod';
import { fetchIntoDocuments } from '../../../../../../connections';
import { apiFirm, route } from '../../../../../../../../shared/server/context';

const schema = z.object({ clientId: z.uuid('Choose a client'), tool: z.string().max(200).nullable(), args: z.record(z.string(), z.string().max(2000)).default({}) });

/** Get data from the project into the client's Documents. */
export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const c = await apiFirm('review');
  return Response.json(await fetchIntoDocuments(c, z.uuid().parse((await params).id), schema.parse(await req.json())));
});
