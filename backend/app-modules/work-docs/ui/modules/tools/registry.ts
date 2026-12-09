/**
 * The tool badge type, as the Document formats cards use it (AuditOS modules/tools/registry.ts, type only).
 */
import type { LucideIcon } from 'lucide-react';

export type BadgeTint = 'green' | 'blue' | 'indigo' | 'amber' | 'rose';

export interface ToolDefinition {
  id: string;
  name: string;
  description: string;
  badge: { text?: string; icon?: LucideIcon; tint: BadgeTint };
}
