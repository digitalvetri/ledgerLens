import 'server-only';
import { z } from 'zod';
import type { bankAccounts } from '@ledgerlens/db';

export const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
export const paise = z.number().int().min(-1_000_000_000_000).max(1_000_000_000_000);

export const createSchema = z.object({
  clientId: z.uuid(),
  bankName: z.string().trim().min(2).max(80),
  accountMasked: z.string().trim().max(30).regex(/\d{4}\D*$/, 'Enter at least the last 4 digits of the account number'),
  ifsc: z.string().trim().toUpperCase().regex(IFSC_RE, 'IFSC looks like SBIN0001234').optional().or(z.literal('').transform(() => undefined)),
  nickname: z.string().trim().max(60).optional(),
  accountType: z.enum(['current', 'savings']).nullable().optional(),
  calledAs: z.string().trim().max(60).nullable().optional(),
  openingBalancePaise: paise.optional(),
  openingDate: isoDate.nullable().optional(),
});

export const patchSchema = z.object({
  nickname: z.string().trim().max(60).nullable().optional(),
  accountType: z.enum(['current', 'savings']).nullable().optional(),
  calledAs: z.string().trim().max(60).nullable().optional(),
  openingBalancePaise: paise.optional(),
  openingDate: isoDate.nullable().optional(),
  archived: z.boolean().optional(),
});

/** Safe view of a bank account: the saved PDF password is never returned, only whether one exists. */
export const accountDTO = (a: typeof bankAccounts.$inferSelect) => ({
  id: a.id,
  clientId: a.clientId,
  kind: a.kind,
  bankName: a.bankName,
  accountMasked: a.accountMasked,
  last4: a.last4,
  ifsc: a.ifsc,
  nickname: a.nickname,
  accountType: a.accountType,
  calledAs: a.calledAs,
  openingBalancePaise: a.openingBalancePaise,
  openingDate: a.openingDate,
  hasPassword: !!a.pdfPasswordEnc,
  archived: !!a.archivedAt,
});
