import type { StatementLine } from '../statement';
import { axis } from './axis';
import { generic } from './generic';
import { hdfc } from './hdfc';
import { icici } from './icici';
import { sbi } from './sbi';

export interface StatementTemplate {
  bank: 'sbi' | 'hdfc' | 'icici' | 'axis' | 'generic';
  /** 0..1 — how strongly the extracted text looks like this layout. */
  detect(text: string): number;
  parse(rows: string[][], tz?: string): StatementLine[];
}

/** Bank templates first; `generic` (the heuristic) last. */
export const TEMPLATES: StatementTemplate[] = [sbi, hdfc, icici, axis, generic];
