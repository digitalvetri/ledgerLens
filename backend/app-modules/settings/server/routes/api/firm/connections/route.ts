import { z } from 'zod';
import { companyOnly, connectProject } from '../../../../connections';
import { apiFirm, route } from '../../../../../../shared/server/context';

const schema = z.object({
  name: z.string().trim().min(1, 'Give it a name').max(80),
  url: z.string().trim().min(1).max(500),
  key: z.string().trim().max(4000).regex(/^[\x21-\x7e]*$/, 'The key has spaces or letters that do not belong in a key').optional(),
});

/** Connect another project over MCP (Company login only). It is saved only after the project has answered. */
export const POST = route(async (req: Request) => {
  const c = await apiFirm('manage_settings');
  companyOnly(c);
  return Response.json({ id: await connectProject(c, schema.parse(await req.json())) }, { status: 201 });
});
