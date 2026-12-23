import { z } from 'zod';
import { route } from '../../../../../../shared/server/context';
import { apiOwner, ownerMessage } from '../../../../owner';

/** User login: a typed message, read like a WhatsApp text ("paid Ravi 5000 cash for rent"). */
export const POST = route(async (req: Request) => {
  const o = await apiOwner('review');
  const b = z.object({ text: z.string() }).parse(await req.json());
  const id = await ownerMessage(o, b.text);
  return Response.json({ id }, { status: 201 });
});
