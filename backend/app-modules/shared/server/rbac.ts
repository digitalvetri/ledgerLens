export type Role = 'owner' | 'admin' | 'staff' | 'viewer';

const rank: Record<Role, number> = { viewer: 0, staff: 1, admin: 2, owner: 3 };

export type Action =
  | 'read'
  | 'review' // approve/edit/reject transactions
  | 'reconcile'
  | 'export'
  | 'ask_in_group'
  | 'manage_clients'
  | 'manage_groups'
  | 'manage_whatsapp'
  | 'manage_members'
  | 'manage_settings'
  | 'share_reports' // client report links, Post to group
  | 'delete_firm';

const minRole: Record<Action, Role> = {
  read: 'viewer',
  review: 'staff',
  reconcile: 'staff',
  export: 'staff',
  ask_in_group: 'staff',
  manage_clients: 'admin',
  manage_groups: 'admin',
  manage_whatsapp: 'admin',
  manage_members: 'admin',
  manage_settings: 'admin',
  share_reports: 'staff',
  delete_firm: 'owner',
};

export const can = (role: Role, action: Action) => rank[role] >= rank[minRole[action]];
export const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', admin: 'Admin', staff: 'Staff', viewer: 'Viewer' };
