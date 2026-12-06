import { apiFirm, route } from '../../../../../../../shared/server/context';
import { rereadTransaction } from '../../../../../reread';

export const POST = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('review');
  return Response.json(await rereadTransaction(c, id));
});
