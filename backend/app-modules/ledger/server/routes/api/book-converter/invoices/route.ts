import { MAX_STATEMENT_BYTES } from '@ledgerlens/core';
import { ExtractorPermanentError, ExtractorTransientError } from '@ledgerlens/core/extractor';
import { bumpUsage, firmKeys } from '@ledgerlens/server';
import { apiFirm, HttpError, route } from '../../../../../../shared/server/context';
import { InvoiceConvertError, readInvoices } from '../../../../invoice-converter';

/** One invoice photo / scan / PDF → its rows for Sales.xlsx or Purchase.xlsx. Reads only; writes nothing to the books. */
export const POST = route(async (req: Request) => {
  const c = await apiFirm('read');
  // Every file read here is paid for with the firm's AI key.
  if (!c.can('review')) throw new HttpError(403, 'View-only members cannot read bills with AI. Ask an admin for Staff access.');
  const form = await req.formData();
  const file = form.get('file');
  if (!(file instanceof File)) throw new HttpError(400, 'Choose the bill photo or PDF.');
  if (file.size > MAX_STATEMENT_BYTES) throw new HttpError(413, 'The file is too large (max 20 MB).');
  const side = form.get('side') === 'purchase' ? 'purchase' : 'sales';
  const { anthropicKey } = await c.db((tx) => firmKeys(tx, c.firmId));
  try {
    const r = await readInvoices(Buffer.from(await file.arrayBuffer()), file.name, side, anthropicKey);
    const big = /sonnet|opus|fable/i.test(r.model);
    await c.db((tx) => bumpUsage(tx, c.firmId, { sonnet: big ? 1 : 0, haiku: big ? 0 : 1, costMicroUsd: r.costMicroUsd }));
    return Response.json({ rows: r.rows });
  } catch (e) {
    if (e instanceof InvoiceConvertError) throw new HttpError(422, e.message);
    if (e instanceof ExtractorTransientError) throw new HttpError(503, "Couldn't reach the AI reader (internet or AI service busy). Try this file again.");
    if (e instanceof ExtractorPermanentError) throw new HttpError(422, `The AI reader could not read this file (${e.message}).`);
    throw e;
  }
});
