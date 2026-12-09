import { MAX_STATEMENT_BYTES } from '@ledgerlens/core';
import { apiFirm, HttpError, route } from '../../../../../shared/server/context';
import { ConvertError, convertBook } from '../../../book-converter';

/** Day book / bank book → Books Ledgers + Vouchers files. Reads the upload only; writes nothing. */
export const POST = route(async (req: Request) => {
  await apiFirm('read');
  const form = await req.formData();
  const file = form.get('file');
  if (!(file instanceof File)) throw new HttpError(400, 'Choose the day book or bank book file.');
  if (file.size > MAX_STATEMENT_BYTES) throw new HttpError(413, 'The file is too large (max 20 MB).');
  const kind = form.get('kind') === 'cash' ? 'cash' : 'bank';
  const debitMeans = form.get('debitMeans') === 'in' ? 'in' : 'out';
  try {
    const r = await convertBook(Buffer.from(await file.arrayBuffer()), file.name, { account: String(form.get('account') ?? ''), kind, debitMeans });
    return Response.json(r);
  } catch (e) {
    if (e instanceof ConvertError) throw new HttpError(422, e.message);
    throw e;
  }
});
