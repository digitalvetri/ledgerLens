import { z } from 'zod';
import { invoiceFlags } from '@ledgerlens/core/invoice-rows';
import { apiFirm, route } from '../../../../../../../shared/server/context';
import { invoicesXlsx } from '../../../../../invoice-converter';

const paise = z.number().int().nullable();
const body = z.object({
  side: z.enum(['sales', 'purchase']),
  rows: z.array(z.object({
    file: z.string(), date: z.string(), number: z.string(), party: z.string(), gstin: z.string(), hsn: z.string(), description: z.string(),
    taxablePaise: paise, cgstPaise: z.number().int(), sgstPaise: z.number().int(), igstPaise: z.number().int(), cessPaise: z.number().int(), totalPaise: paise,
  })).min(1).max(5000),
});

/** The checked rows → Sales.xlsx / Purchase.xlsx for Books → Import. */
export const POST = route(async (req: Request) => {
  await apiFirm('read');
  const { side, rows } = body.parse(await req.json());
  const buf = await invoicesXlsx(rows.map((r) => ({ ...r, flags: invoiceFlags(r, side) })), side);
  return new Response(new Uint8Array(buf), {
    headers: {
      'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'content-disposition': `attachment; filename="${side === 'sales' ? 'Sales' : 'Purchase'}.xlsx"`,
    },
  });
});
