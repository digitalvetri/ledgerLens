/** The platform audit log in plain words. Pure; used by the Audit log page and the Overview. */
type Meta = Record<string, unknown>;
export type AuditWords = { what: string; details: string };

const ROLE: Record<string, string> = { owner: 'Owner', admin: 'Admin', staff: 'Staff', viewer: 'Viewer (can only look)' };
const role = (r: unknown) => ROLE[String(r)] ?? String(r ?? '');
const join = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' · ');
const count = (n: unknown, one: string, many: string) => `${Number(n) || 0} ${Number(n) === 1 ? one : many}`;

/** `firmName` gives an organization's name from its id, or nothing when it no longer exists. */
export function auditWords(r: { action: string; entity_id: string | null; meta: Meta | null }, firmName: (id: string) => string | undefined): AuditWords {
  const m = r.meta ?? {};
  const s = (k: string) => (typeof m[k] === 'string' ? (m[k] as string) : '');
  const firm = (id: string | null) => (id && firmName(id)) || 'an organization that no longer exists';
  const email = s('email');
  const of = () => s('firmName') || firm(s('firmId') || null);
  const reason = s('reason') && `Reason: ${s('reason')}`;
  const w = (what: string, ...details: (string | false | null | undefined)[]): AuditWords => ({ what, details: join(...details) });
  switch (r.action) {
    case 'admin.user_create':
      return w('Login created', email, s('firmId') && `added to ${of()} as ${role(m.firmRole)}`, m.platformRole === 'admin' && 'as an admin of this site', m.setupEmail === true && 'asked by email to choose a password');
    case 'admin.user_delete':
      return w('Login deleted', email, Array.isArray(m.firms) && m.firms.length > 0 && `was in ${m.firms.join(', ')}`);
    case 'admin.user_update':
      return w('Login details changed', s('was') && s('was') !== email ? `${s('was')} is now ${email}` : email, s('name') && `name is now ${s('name')}`);
    case 'admin.user_set_role':
      return w(m.role === 'admin' ? 'Made an admin of this site' : 'No longer an admin of this site', email);
    case 'admin.user_ban':
      return w('Login banned', email, 'cannot sign in', m.days ? `for ${count(m.days, 'day', 'days')}` : '', reason);
    case 'admin.user_unban':
      return w('Ban removed', email, 'can sign in again');
    case 'admin.user_set_password':
      return w('New password set', email);
    case 'admin.user_send_reset':
      return w('Password reset email sent', email);
    case 'admin.user_revoke_sessions':
      return w('Signed out everywhere', email);
    case 'admin.user_approve':
      return w('Access given', email);
    case 'admin.user_reject':
      return w('Access taken away', email);
    case 'admin.user_login_create':
      return w('User login created', s('business'), s('owner'));
    case 'admin.user_login_block':
      return w('User login blocked', s('name'), email, reason);
    case 'admin.user_login_unblock':
      return w('User login unblocked', s('name'), email);
    case 'admin.user_login_delete':
      return w('User login deleted', s('name'), email, `${count(m.files, 'file', 'files')} removed`, m.signInRemoved === false && 'the sign-in was kept, it is used elsewhere');
    case 'admin.user_logins_export':
      return w('User accounts list downloaded', count(m.rows, 'account', 'accounts'));
    case 'admin.user_ai_key_update':
      return w('AI key for User logins changed', `used by ${count(m.users, 'account', 'accounts')}`, Number(m.released) > 0 && `${count(m.released, 'waiting file', 'waiting files')} sent for reading`);
    case 'admin.firm_create':
      return w('Organization created', s('name'), s('owner') && `owner ${s('owner')}`);
    case 'admin.firm_update':
      return w('Organization renamed', s('name') && `new name ${s('name')}`);
    case 'admin.firm_delete':
      return w('Organization deleted', s('name'), `${count(m.objectsRemoved, 'file', 'files')} removed`);
    case 'admin.licence_suspended':
      return w('Organization suspended', firm(r.entity_id));
    case 'admin.licence_active':
      return w('Organization active again', firm(r.entity_id));
    case 'admin.member_add':
      return w('Person added to an organization', email, `${of()}, as ${role(m.role)}`);
    case 'admin.member_role':
      return w('Role in an organization changed', email, `${of()}, now ${role(m.role)}`);
    case 'admin.member_remove':
      return w('Person removed from an organization', email, of());
    case 'platform.admin_bootstrap':
      return w('Made an admin of this site', 'the email is on the admin list in the server settings');
    case 'admin.backup_excel':
      return w('Backup opened in Excel', s('name'));
    case 'admin.backup_download':
      return w('Backup downloaded', s('name'));
    case 'db_ops.backup':
      return w('Backup started', 'from the System page');
    case 'db_ops.health_check':
      return w('Database check started', 'from the System page');
    case 'db_ops.restore_test':
      return w('Backup test started', 'from the System page');
  }
  // A new action without words yet: still readable, never code.
  const plain = r.action.replace(/^[a-z_]+\./, '').replace(/_/g, ' ');
  return w(plain.charAt(0).toUpperCase() + plain.slice(1), email || s('name'));
}
