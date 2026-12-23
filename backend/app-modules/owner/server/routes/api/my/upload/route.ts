import { route } from '../../../../../../shared/server/context';
import { apiOwner, ownerUpload, prepareUploads } from '../../../../owner';

/** User login: files with one caption each (same order). Nothing is uploaded unless every file has a caption. */
export const POST = route(async (req: Request) => {
  const o = await apiOwner('review');
  const form = await req.formData();
  const files = form.getAll('files').filter((f): f is File => f instanceof File);
  const captions = form.getAll('captions').map((c) => String(c));
  const items = prepareUploads(files, captions);
  const ids = await ownerUpload(o, items);
  return Response.json({ ids }, { status: 201 });
});
