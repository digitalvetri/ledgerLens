/**
 * PLACE OF SUPPLY → TAX SPLIT (AuditOS invoice/supply.ts, the parts quotations use).
 *
 * Intra-state supply is CGST + SGST, inter-state is IGST. When the server can see both the firm's state and
 * the place of supply it decides; otherwise the request's `is_inter_state` is used. The firm's state comes
 * from the firm's GSTIN in LedgerLens (firms.gstin, Settings); when that is not set the builder's choice stands.
 */
import { z } from 'zod';
import { eq, firms } from '@ledgerlens/db';
import { currentCtx, rawTx } from '../../../data-entry/server/lib/prisma';
import { gstinStateCode, stateNameToCode } from './states';

/** "true"/"false" from a form, or a real boolean. */
export const formBool = z.union([z.boolean(), z.enum(['true', 'false']).transform((v) => v === 'true')]);

/** 'Tamil Nadu (33)' / 'Tamil Nadu' / 'TN' → '33'. Null when unrecognised. */
export function placeOfSupplyCode(pos: string | null | undefined): string | null {
  if (!pos) return null;
  const coded = /\((\d{2})\)\s*$/.exec(pos);
  if (coded) return coded[1];
  return stateNameToCode(pos);
}

/** A place of supply on a request: blank, or a state the list knows. */
export const placeOfSupplySchema = z
  .string()
  .trim()
  .max(100)
  .refine((v) => v === '' || placeOfSupplyCode(v) !== null, 'Choose the place of supply from the list of states.')
  .nullish();

/** The firm's GSTIN (LedgerLens Settings), null when not set. */
export async function firmGstin(): Promise<string | null> {
  const [row] = await rawTx().select({ gstin: firms.gstin }).from(firms).where(eq(firms.id, currentCtx().firmId));
  return row?.gstin?.trim() || null;
}

/** Server-derived when both states are known; otherwise what was asked for. */
export function resolveInterState(placeOfSupply: string | null | undefined, firmGstinValue: string | null | undefined, requested: boolean | undefined): boolean {
  const pos = placeOfSupplyCode(placeOfSupply);
  const firm = gstinStateCode(firmGstinValue?.trim() || null);
  if (pos && firm) return pos !== firm;
  return requested ?? false;
}
