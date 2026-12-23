import { route } from '../../../../../../../shared/server/context';
import { apiOwner } from '../../../../../owner';
import { answerQuestion } from '../../../../../questions';

/** User login: answer one question (confirm with corrections, or not a real entry). */
export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params;
  const o = await apiOwner('review');
  await answerQuestion(o, id, await req.json());
  return Response.json({ ok: true });
});
