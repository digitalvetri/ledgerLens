import { describe, expect, it } from 'vitest';
import { emails } from './emails';

/** Every template renders in plain Node (the worker), not only inside Next. */
describe('email templates', () => {
  it('render html + text', async () => {
    const all = await Promise.all([
      emails.auth('Sign in', 'body', 'https://x.test/a', 'Sign in'),
      emails.invite({ firmName: 'F', inviter: 'I', role: 'staff', url: 'https://x.test/i' }),
      emails.registrationPending({ name: 'A', email: 'a@x.test', url: 'https://x.test/admin/users' }),
      emails.accountApproved({ name: 'A', url: 'https://x.test/sign-in' }),
      emails.memberCreated({ name: 'A', firmName: 'F', role: 'staff', url: 'https://x.test/reset', setPassword: true }),
      emails.aiKeyMissing({ firmName: 'F', url: 'https://x.test/settings/api-keys', held: 3 }),
      emails.waDisconnected({ firmName: 'F', phone: '+91', url: 'https://x.test/w' }),
      emails.scheduledExport({ firmName: 'F', period: '2026-10', url: 'https://x.test/api/exports/1/download', files: 3 }),
    ]);
    for (const m of all) {
      expect(m.html).toContain('LedgerLens');
      expect(m.text.length).toBeGreaterThan(20);
    }
    expect(all.find((m) => m.subject.includes('ledgers'))!.text).toContain('https://x.test/api/exports/1/download');
  });
});
