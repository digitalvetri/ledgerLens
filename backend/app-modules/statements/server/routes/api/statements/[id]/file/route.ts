import { objectResponse } from '@ledgerlens/server';
import { apiFirm, route } from '../../../../../../../shared/server/context';
import { loadStatement, mimeOf } from '../../shared';

type Ctx = { params: Promise<{ id: string }> };

/** The original file as received (WhatsApp or upload), after the firm check. `?download=1` saves it instead of opening it. */
export const GET = route(async (req: Request, { params }: Ctx) => {
  const { id } = await params;
  const c = await apiFirm('read');
  const s = await c.db((tx) => loadStatement(tx, c.firmId, id));
  const download = new URL(req.url).searchParams.get('download') === '1';
  const name = s.fileName ?? s.fileKey.split('/').pop() ?? 'statement';
  return objectResponse(s.fileKey, { contentType: mimeOf(name) === 'application/octet-stream' ? undefined : mimeOf(name), downloadName: download ? name : undefined });
});
