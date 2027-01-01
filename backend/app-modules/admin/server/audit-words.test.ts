import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { auditWords } from '../audit-words';

const names = (id: string) => ({ f1: 'Sharma & Associates' })[id];
const say = (action: string, meta: Record<string, unknown> = {}, entity_id: string | null = null) => auditWords({ action, meta, entity_id }, names);

describe('audit log in plain words', () => {
  it('says what happened and to whom', () => {
    expect(say('admin.user_delete', { email: 'a@x.test', firms: ['Sharma & Associates'] })).toEqual({ what: 'Login deleted', details: 'a@x.test · was in Sharma & Associates' });
    expect(say('admin.member_role', { firmId: 'f1', role: 'viewer' }).details).toBe('Sharma & Associates, now Viewer (can only look)');
    expect(say('admin.licence_suspended', { status: 'suspended' }, 'gone').details).toBe('an organization that no longer exists');
    expect(say('admin.user_set_role', { role: 'user', email: 'a@x.test' }).what).toBe('No longer an admin of this site');
  });
  it('has words for every action the admin area writes', () => {
    const dir = fileURLToPath(new URL('./routes/api/admin', import.meta.url));
    const src = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('route.ts')).map((f) => readFileSync(`${dir}/${f}`, 'utf8')).join('\n');
    const fixed = [...src.matchAll(/platformAudit\(\{[^\n]*?'(admin\.\w+)'/g)].map((x) => x[1]!);
    const user = ['update', 'set_role', 'ban', 'unban', 'set_password', 'send_reset', 'revoke_sessions', 'approve', 'reject'].map((a) => `admin.user_${a}`);
    const all = [...fixed, ...user, 'admin.user_login_block', 'admin.user_login_unblock', 'admin.licence_active', 'admin.licence_suspended', 'db_ops.backup', 'db_ops.health_check', 'db_ops.restore_test', 'platform.admin_bootstrap'];
    expect(fixed.length).toBeGreaterThan(8);
    const words = readFileSync(fileURLToPath(new URL('../audit-words.ts', import.meta.url)), 'utf8');
    for (const a of all) expect(words, a).toContain(`case '${a}'`);
  });
  it('never shows code for an action it does not know', () => {
    expect(say('admin.some_new_thing', { email: 'a@x.test', x: { y: 1 } })).toEqual({ what: 'Some new thing', details: 'a@x.test' });
  });
});
