import { apiFirm, route } from '@/lib/context';
import { reviewTransaction } from '@/lib/txn-actions';

export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const c = await apiFirm('review');
  return Response.json(await reviewTransaction(c, id, await req.json()));
});
