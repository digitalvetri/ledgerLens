/** Six-phases Phase 4: a job out of retries leaves its statement / document / capture saying it failed and why. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bankStatements, captures, clientDocuments, closeAppDb, eq, withFirm } from '@ledgerlens/db';
import { makeFirm, makeGroup } from '@ledgerlens/db/testkit';
import { recordFinalFailure } from './processors/final-failure';

let firmId: string, clientId: string;
beforeAll(async () => {
  ({ firmId } = await makeFirm());
  ({ clientId } = await makeGroup(firmId, { clientName: 'Retry Co' }));
});
afterAll(() => closeAppDb());

describe('final job failures are recorded', () => {
  it('statement: failed with the reason, and its document says so', async () => {
    const statementId = randomUUID(), docId = randomUUID();
    await withFirm(firmId, async (tx) => {
      await tx.insert(bankStatements).values({ id: statementId, firmId, clientId, bankName: 'X', fileKey: 'k', fileName: 's.pdf', source: 'upload', parseStatus: 'queued' });
      await tx.insert(clientDocuments).values({ id: docId, firmId, clientId, fileName: 's.pdf', mime: 'application/pdf', bytes: 1, fileKey: 'k', status: 'sorted', docType: 'bank_statement', typeSource: 'ai', statementId });
    });
    await recordFinalFailure('statement-intake', { firmId, statementId }, 'timeout reading the PDF');
    const [s] = await withFirm(firmId, (tx) => tx.select().from(bankStatements).where(eq(bankStatements.id, statementId)));
    expect(s).toMatchObject({ parseStatus: 'failed', parseError: expect.stringMatching(/timeout reading the PDF.*Read again/) });
    const [d] = await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.id, docId)));
    expect(d!.result).toMatchObject({ held: true, note: expect.stringMatching(/could not be read after several tries/) });
  });

  it('document: sorted but not entered gets a failure result; still reading goes back to uploaded with the reason', async () => {
    const a = randomUUID(), b = randomUUID();
    await withFirm(firmId, (tx) => tx.insert(clientDocuments).values([
      { id: a, firmId, clientId, fileName: 'a.pdf', mime: 'application/pdf', bytes: 1, fileKey: 'k', status: 'sorted', docType: 'sales_invoice', typeSource: 'ai' },
      { id: b, firmId, clientId, fileName: 'b.pdf', mime: 'application/pdf', bytes: 1, fileKey: 'k', status: 'reading' },
    ]));
    await recordFinalFailure('document-sort', { firmId, documentId: a }, 'boom');
    await recordFinalFailure('document-sort', { firmId, documentId: b }, 'boom');
    const get = async (id: string) => (await withFirm(firmId, (tx) => tx.select().from(clientDocuments).where(eq(clientDocuments.id, id))))[0]!;
    expect((await get(a)).result?.note).toMatch(/Processing failed after several tries: boom — use "Try again"/);
    expect(await get(b)).toMatchObject({ status: 'uploaded', reason: expect.stringMatching(/Processing failed after several tries/) });
  });

  it('WhatsApp capture: failed with the reason', async () => {
    const [c] = await withFirm(firmId, (tx) => tx.insert(captures).values({ firmId, clientId, waMessageId: `t-${randomUUID()}`, messageTs: new Date(), kind: 'image', status: 'queued' }).returning());
    await recordFinalFailure('extract', { firmId, captureId: c!.id }, 'model overloaded');
    const [now] = await withFirm(firmId, (tx) => tx.select().from(captures).where(eq(captures.id, c!.id)));
    expect(now).toMatchObject({ status: 'failed', error: expect.stringMatching(/model overloaded/) });
  });
});
