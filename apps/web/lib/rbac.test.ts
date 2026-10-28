import { describe, expect, it } from 'vitest';
import { can } from './rbac';

describe('rbac', () => {
  it('matches §2.2', () => {
    expect(can('viewer', 'read')).toBe(true);
    expect(can('viewer', 'review')).toBe(false);
    expect(can('staff', 'review')).toBe(true);
    expect(can('staff', 'export')).toBe(true);
    expect(can('staff', 'manage_members')).toBe(false);
    expect(can('admin', 'manage_whatsapp')).toBe(true);
    expect(can('admin', 'delete_firm')).toBe(false);
    expect(can('owner', 'delete_firm')).toBe(true);
  });
});
