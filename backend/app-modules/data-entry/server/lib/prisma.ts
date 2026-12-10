/**
 * Prisma-style data access over Drizzle, for the Data entry code ported from AuditOS.
 *
 * Why: the AuditOS bookkeeping services (engine, reports, banking, GST, import) are written against Prisma.
 * Re-typing ~400 queries by hand would risk changing the accounting rules, so the ported services keep their
 * calls (`prisma.bookkeepingVoucher.findMany({ where, include, orderBy })`) and this module runs them on the
 * LedgerLens database through Drizzle, inside the request's firm-scoped (RLS) transaction.
 *
 * Only the Prisma features the ported code uses are supported: where (equals/in/notIn/lt/lte/gt/gte/not/
 * contains/startsWith/endsWith, mode insensitive, AND/OR/NOT, relation filters is/isNot/some/none/every and
 * plain to-one filters), select / include (nested, with where/orderBy/take on to-many, _count), orderBy
 * (scalars and to-one relations), take/skip, create/createMany/update/updateMany/upsert/delete/deleteMany,
 * count, aggregate, groupBy, $transaction(fn), and number ops { increment, decrement, set }.
 *
 * Every query runs on the transaction bound by `runWithDb` (AsyncLocalStorage), so RLS (app.firm_id) applies
 * to all of it and firm_id is filled in on every insert.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import Decimal from 'decimal.js';
const DecimalJs = Decimal;
type DecimalJs = Decimal;
import { and, asc, desc, eq, getTableColumns, getTableName, gt, gte, ilike, inArray, isNotNull, isNull, like, lt, lte, ne, not, or, sql, type SQL } from 'drizzle-orm';
import { alias, PgNumeric, type PgColumn, type PgTable } from 'drizzle-orm/pg-core';
import {
  deAttendanceRecords,
  deBackups,
  deBankCategorizeRules,
  deBankReconciliations,
  deBankStatementLines,
  deBillAllocations,
  deOpeningBills,
  deClientReports,
  deCompanies,
  deEmployees,
  deFinancialYears,
  deGodowns,
  deGroups,
  deImportMappings,
  deImportRuns,
  deLedgers,
  dePayHeads,
  dePayrollImports,
  dePayrollLines,
  dePayrollPayments,
  dePayrollRuns,
  deSalaryStructureLines,
  deSettings,
  deStockBatches,
  deStockCategories,
  deStockGroups,
  deStockItems,
  deStockOpenings,
  deTaxRates,
  deUnits,
  deVoucherEntries,
  deVoucherItems,
  deVoucherRevisions,
  deVouchers,
  deVoucherTypes,
  toolDocuments,
  toolDocumentVersions,
  toolJobs,
  wdDocs,
  wdEngagementFeeItems,
  wdEngagementLetters,
  wdLetterheads,
  wdQuotationItems,
  wdQuotations,
  wdQuotationTemplates,
  wdQuotationWorkItems,
  wdQuotationWorkSections,
  wdServiceMasterItems,
  wdServiceMasters,
  type Tx,
} from '@ledgerlens/db';

export { Decimal };

// ------------------------------------------------------------------ request binding

interface Ctx {
  tx: Tx;
  firmId: string;
  userId: string | null;
}
const store = new AsyncLocalStorage<Ctx>();

/** Run `fn` with every `prisma.*` call bound to this firm-scoped transaction. */
export function runWithDb<T>(ctx: Ctx, fn: () => Promise<T>): Promise<T> {
  return store.run(ctx, fn);
}
export function currentCtx(): Ctx {
  const c = store.getStore();
  if (!c) throw new Error('Data entry: no database context (call inside runWithDb)');
  return c;
}
const tx = () => currentCtx().tx;

/** Soft-delete filter, same as AuditOS `alive`. */
export const alive = { deletedAt: null } as const;

// ------------------------------------------------------------------ models

type RelKind = 'one' | 'many' | 'oneRev';
interface Rel {
  kind: RelKind;
  model: ModelName;
  /** one: this model's FK column key. many / oneRev: this model's key (id). */
  local: string;
  /** one: target key (id). many / oneRev: target FK column key. */
  foreign: string;
}
interface ModelDef {
  table: PgTable;
  rel: Record<string, Rel>;
}
const one = (model: ModelName, local: string): Rel => ({ kind: 'one', model, local, foreign: 'id' });
const many = (model: ModelName, foreign: string): Rel => ({ kind: 'many', model, local: 'id', foreign });
const oneRev = (model: ModelName, foreign: string): Rel => ({ kind: 'oneRev', model, local: 'id', foreign });

type ModelName =
  | 'bookkeepingCompany'
  | 'bookkeepingImportMapping'
  | 'bookkeepingImportRun'
  | 'bookkeepingClientReport'
  | 'bookkeepingFinancialYear'
  | 'bookkeepingGroup'
  | 'bookkeepingLedger'
  | 'bookkeepingVoucherType'
  | 'bookkeepingVoucher'
  | 'bookkeepingVoucherEntry'
  | 'bookkeepingBillAllocation'
  | 'bookkeepingOpeningBill'
  | 'bookkeepingVoucherItem'
  | 'bookkeepingVoucherRevision'
  | 'bookkeepingStockGroup'
  | 'bookkeepingStockCategory'
  | 'bookkeepingUnit'
  | 'bookkeepingGodown'
  | 'bookkeepingStockItem'
  | 'bookkeepingStockOpening'
  | 'bookkeepingStockBatch'
  | 'bookkeepingEmployee'
  | 'bookkeepingPayHead'
  | 'bookkeepingSalaryStructureLine'
  | 'bookkeepingAttendanceRecord'
  | 'bookkeepingPayrollRun'
  | 'bookkeepingPayrollLine'
  | 'bookkeepingPayrollPayment'
  | 'bookkeepingPayrollImport'
  | 'bookkeepingBankStatementLine'
  | 'bookkeepingBankReconciliation'
  | 'bookkeepingBankCategorizeRule'
  | 'bookkeepingTaxRate'
  | 'bookkeepingSetting'
  | 'bookkeepingBackup'
  // Tools & Converters (backend/app-modules/tools) — same request binding, same firm-scoped transaction.
  | 'toolDocument'
  | 'toolDocumentVersion'
  | 'toolJob'
  // Document formats (work-docs module)
  | 'workstationDoc'
  | 'quotation'
  | 'quotationItem'
  | 'quotationWorkSection'
  | 'quotationWorkItem'
  | 'quotationTemplate'
  | 'engagementLetter'
  | 'engagementFeeItem'
  | 'serviceMaster'
  | 'serviceMasterItem'
  | 'letterhead';

const MODELS: Record<ModelName, ModelDef> = {
  // Document formats (work-docs module)
  workstationDoc: { table: wdDocs, rel: {} },
  quotation: { table: wdQuotations, rel: { items: many('quotationItem', 'quotationId'), workSections: many('quotationWorkSection', 'quotationId') } },
  quotationItem: { table: wdQuotationItems, rel: { quotation: one('quotation', 'quotationId') } },
  quotationWorkSection: { table: wdQuotationWorkSections, rel: { quotation: one('quotation', 'quotationId'), items: many('quotationWorkItem', 'sectionId') } },
  quotationWorkItem: { table: wdQuotationWorkItems, rel: { section: one('quotationWorkSection', 'sectionId') } },
  quotationTemplate: { table: wdQuotationTemplates, rel: {} },
  engagementLetter: { table: wdEngagementLetters, rel: { feeItems: many('engagementFeeItem', 'letterId') } },
  engagementFeeItem: { table: wdEngagementFeeItems, rel: { letter: one('engagementLetter', 'letterId') } },
  serviceMaster: { table: wdServiceMasters, rel: { items: many('serviceMasterItem', 'masterId') } },
  serviceMasterItem: { table: wdServiceMasterItems, rel: { master: one('serviceMaster', 'masterId') } },
  letterhead: { table: wdLetterheads, rel: {} },
  bookkeepingCompany: {
    table: deCompanies,
    rel: {
      financialYears: many('bookkeepingFinancialYear', 'tallyCompanyId'),
      groups: many('bookkeepingGroup', 'tallyCompanyId'),
      ledgers: many('bookkeepingLedger', 'tallyCompanyId'),
      vouchers: many('bookkeepingVoucher', 'tallyCompanyId'),
    },
  },
  bookkeepingImportMapping: { table: deImportMappings, rel: { company: one('bookkeepingCompany', 'tallyCompanyId'), runs: many('bookkeepingImportRun', 'mappingId') } },
  bookkeepingImportRun: { table: deImportRuns, rel: { company: one('bookkeepingCompany', 'tallyCompanyId'), mapping: one('bookkeepingImportMapping', 'mappingId') } },
  bookkeepingClientReport: { table: deClientReports, rel: { company: one('bookkeepingCompany', 'tallyCompanyId') } },
  bookkeepingFinancialYear: { table: deFinancialYears, rel: { company: one('bookkeepingCompany', 'tallyCompanyId'), vouchers: many('bookkeepingVoucher', 'financialYearId') } },
  bookkeepingGroup: {
    table: deGroups,
    rel: {
      company: one('bookkeepingCompany', 'tallyCompanyId'),
      parentGroup: one('bookkeepingGroup', 'parentGroupId'),
      children: many('bookkeepingGroup', 'parentGroupId'),
      ledgers: many('bookkeepingLedger', 'groupId'),
    },
  },
  bookkeepingLedger: {
    table: deLedgers,
    rel: {
      company: one('bookkeepingCompany', 'tallyCompanyId'),
      group: one('bookkeepingGroup', 'groupId'),
      openingBalanceAsOf: one('bookkeepingFinancialYear', 'openingBalanceAsOfFyId'),
      entries: many('bookkeepingVoucherEntry', 'ledgerId'),
      partyVouchers: many('bookkeepingVoucher', 'partyLedgerId'),
      allocations: many('bookkeepingBillAllocation', 'ledgerId'),
      statementLines: many('bookkeepingBankStatementLine', 'bankLedgerId'),
      reconciliations: many('bookkeepingBankReconciliation', 'bankLedgerId'),
      categorizeRules: many('bookkeepingBankCategorizeRule', 'counterLedgerId'),
    },
  },
  bookkeepingVoucherType: { table: deVoucherTypes, rel: { company: one('bookkeepingCompany', 'tallyCompanyId'), vouchers: many('bookkeepingVoucher', 'voucherTypeId') } },
  bookkeepingVoucher: {
    table: deVouchers,
    rel: {
      company: one('bookkeepingCompany', 'tallyCompanyId'),
      financialYear: one('bookkeepingFinancialYear', 'financialYearId'),
      voucherType: one('bookkeepingVoucherType', 'voucherTypeId'),
      partyLedger: one('bookkeepingLedger', 'partyLedgerId'),
      entries: many('bookkeepingVoucherEntry', 'voucherId'),
      allocations: many('bookkeepingBillAllocation', 'voucherId'),
      revisions: many('bookkeepingVoucherRevision', 'voucherId'),
      items: many('bookkeepingVoucherItem', 'voucherId'),
    },
  },
  bookkeepingVoucherEntry: {
    table: deVoucherEntries,
    rel: {
      voucher: one('bookkeepingVoucher', 'voucherId'),
      ledger: one('bookkeepingLedger', 'ledgerId'),
      allocations: many('bookkeepingBillAllocation', 'voucherEntryId'),
      statementLine: one('bookkeepingBankStatementLine', 'bankStatementLineId'),
    },
  },
  bookkeepingBillAllocation: {
    table: deBillAllocations,
    rel: {
      voucher: one('bookkeepingVoucher', 'voucherId'),
      voucherEntry: one('bookkeepingVoucherEntry', 'voucherEntryId'),
      ledger: one('bookkeepingLedger', 'ledgerId'),
    },
  },
  bookkeepingVoucherItem: {
    table: deVoucherItems,
    rel: {
      voucher: one('bookkeepingVoucher', 'voucherId'),
      stockItem: one('bookkeepingStockItem', 'stockItemId'),
      godown: one('bookkeepingGodown', 'godownId'),
      batch: one('bookkeepingStockBatch', 'batchId'),
    },
  },
  bookkeepingOpeningBill: { table: deOpeningBills, rel: { ledger: one('bookkeepingLedger', 'ledgerId') } },
  bookkeepingVoucherRevision: { table: deVoucherRevisions, rel: { voucher: one('bookkeepingVoucher', 'voucherId') } },
  bookkeepingStockGroup: {
    table: deStockGroups,
    rel: {
      company: one('bookkeepingCompany', 'tallyCompanyId'),
      parent: one('bookkeepingStockGroup', 'parentId'),
      children: many('bookkeepingStockGroup', 'parentId'),
      items: many('bookkeepingStockItem', 'stockGroupId'),
    },
  },
  bookkeepingStockCategory: { table: deStockCategories, rel: { company: one('bookkeepingCompany', 'tallyCompanyId'), items: many('bookkeepingStockItem', 'categoryId') } },
  bookkeepingUnit: { table: deUnits, rel: { company: one('bookkeepingCompany', 'tallyCompanyId'), items: many('bookkeepingStockItem', 'unitId') } },
  bookkeepingGodown: {
    table: deGodowns,
    rel: {
      company: one('bookkeepingCompany', 'tallyCompanyId'),
      parent: one('bookkeepingGodown', 'parentId'),
      children: many('bookkeepingGodown', 'parentId'),
      items: many('bookkeepingVoucherItem', 'godownId'),
      openings: many('bookkeepingStockOpening', 'godownId'),
    },
  },
  bookkeepingStockItem: {
    table: deStockItems,
    rel: {
      company: one('bookkeepingCompany', 'tallyCompanyId'),
      stockGroup: one('bookkeepingStockGroup', 'stockGroupId'),
      category: one('bookkeepingStockCategory', 'categoryId'),
      unit: one('bookkeepingUnit', 'unitId'),
      batches: many('bookkeepingStockBatch', 'stockItemId'),
      openings: many('bookkeepingStockOpening', 'stockItemId'),
      voucherItems: many('bookkeepingVoucherItem', 'stockItemId'),
    },
  },
  bookkeepingStockOpening: {
    table: deStockOpenings,
    rel: {
      stockItem: one('bookkeepingStockItem', 'stockItemId'),
      godown: one('bookkeepingGodown', 'godownId'),
      batch: one('bookkeepingStockBatch', 'batchId'),
    },
  },
  bookkeepingStockBatch: {
    table: deStockBatches,
    rel: {
      stockItem: one('bookkeepingStockItem', 'stockItemId'),
      items: many('bookkeepingVoucherItem', 'batchId'),
      openings: many('bookkeepingStockOpening', 'batchId'),
    },
  },
  bookkeepingEmployee: {
    table: deEmployees,
    rel: {
      company: one('bookkeepingCompany', 'tallyCompanyId'),
      structureLines: many('bookkeepingSalaryStructureLine', 'employeeId'),
      attendance: many('bookkeepingAttendanceRecord', 'employeeId'),
      payrollLines: many('bookkeepingPayrollLine', 'employeeId'),
    },
  },
  bookkeepingPayHead: {
    table: dePayHeads,
    rel: {
      company: one('bookkeepingCompany', 'tallyCompanyId'),
      ledger: one('bookkeepingLedger', 'ledgerId'),
      payableLedger: one('bookkeepingLedger', 'payableLedgerId'),
      structureLines: many('bookkeepingSalaryStructureLine', 'payHeadId'),
      payrollLines: many('bookkeepingPayrollLine', 'payHeadId'),
    },
  },
  bookkeepingSalaryStructureLine: {
    table: deSalaryStructureLines,
    rel: { employee: one('bookkeepingEmployee', 'employeeId'), payHead: one('bookkeepingPayHead', 'payHeadId') },
  },
  bookkeepingAttendanceRecord: { table: deAttendanceRecords, rel: { employee: one('bookkeepingEmployee', 'employeeId') } },
  bookkeepingPayrollRun: {
    table: dePayrollRuns,
    rel: { company: one('bookkeepingCompany', 'tallyCompanyId'), lines: many('bookkeepingPayrollLine', 'payrollRunId'), payments: many('bookkeepingPayrollPayment', 'payrollRunId') },
  },
  bookkeepingPayrollPayment: {
    table: dePayrollPayments,
    rel: { run: one('bookkeepingPayrollRun', 'payrollRunId'), employee: one('bookkeepingEmployee', 'employeeId'), ledger: one('bookkeepingLedger', 'ledgerId') },
  },
  bookkeepingPayrollImport: { table: dePayrollImports, rel: { company: one('bookkeepingCompany', 'tallyCompanyId') } },
  bookkeepingPayrollLine: {
    table: dePayrollLines,
    rel: {
      run: one('bookkeepingPayrollRun', 'payrollRunId'),
      employee: one('bookkeepingEmployee', 'employeeId'),
      payHead: one('bookkeepingPayHead', 'payHeadId'),
    },
  },
  bookkeepingBankStatementLine: {
    table: deBankStatementLines,
    rel: {
      company: one('bookkeepingCompany', 'tallyCompanyId'),
      bankLedger: one('bookkeepingLedger', 'bankLedgerId'),
      entry: oneRev('bookkeepingVoucherEntry', 'bankStatementLineId'),
    },
  },
  bookkeepingBankReconciliation: { table: deBankReconciliations, rel: { company: one('bookkeepingCompany', 'tallyCompanyId'), bankLedger: one('bookkeepingLedger', 'bankLedgerId') } },
  bookkeepingBankCategorizeRule: {
    table: deBankCategorizeRules,
    rel: { company: one('bookkeepingCompany', 'tallyCompanyId'), counterLedger: one('bookkeepingLedger', 'counterLedgerId') },
  },
  bookkeepingTaxRate: { table: deTaxRates, rel: { company: one('bookkeepingCompany', 'tallyCompanyId') } },
  bookkeepingSetting: { table: deSettings, rel: { company: one('bookkeepingCompany', 'tallyCompanyId') } },
  bookkeepingBackup: { table: deBackups, rel: { company: one('bookkeepingCompany', 'tallyCompanyId') } },
  toolDocument: {
    table: toolDocuments,
    rel: {
      parentDocument: one('toolDocument', 'parentDocumentId'),
      versions: many('toolDocumentVersion', 'documentId'),
      inputJobs: many('toolJob', 'inputDocumentId'),
      outputJobs: many('toolJob', 'outputDocumentId'),
    },
  },
  toolDocumentVersion: { table: toolDocumentVersions, rel: { document: one('toolDocument', 'documentId') } },
  toolJob: { table: toolJobs, rel: { inputDocument: one('toolDocument', 'inputDocumentId'), outputDocument: one('toolDocument', 'outputDocumentId') } },
};

/** AuditOS field names that differ from the LedgerLens column keys. */
const FIELD_ALIAS: Record<string, string> = { organisationId: 'firmId' };

type Row = Record<string, unknown>;
type Where = Record<string, unknown>;
type AnyTable = PgTable & Record<string, unknown>;

const colsCache = new WeakMap<object, Record<string, PgColumn>>();
function columnsOf(t: PgTable): Record<string, PgColumn> {
  let c = colsCache.get(t);
  if (!c) {
    c = getTableColumns(t) as Record<string, PgColumn>;
    colsCache.set(t, c);
  }
  return c;
}
/** The column object for `key` on table `t` (which may be an alias). */
function col(def: ModelDef, t: PgTable, key: string): PgColumn | undefined {
  const k = FIELD_ALIAS[key] ?? key;
  if (!(k in columnsOf(def.table))) return undefined;
  return (t as AnyTable)[k] as PgColumn;
}
function mustCol(def: ModelDef, t: PgTable, key: string): PgColumn {
  const c = col(def, t, key);
  if (!c) throw new Error(`Data entry: unknown field "${key}"`);
  return c;
}

let aliasSeq = 0;
/** FROM item (`"table" "alias"`) of each alias made below; an alias alone renders as just its name. */
const aliasFrom = new WeakMap<object, SQL>();
const freshAlias = (t: PgTable) => {
  const name = `r${++aliasSeq % 1_000_000}`;
  const a = alias(t, name);
  aliasFrom.set(a, sql`${sql.identifier(getTableName(t))} ${sql.identifier(name)}`);
  return a;
};
const fromOf = (a: PgTable) => aliasFrom.get(a)!;

// ------------------------------------------------------------------ value conversion

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !(v instanceof Date) && !(v instanceof Decimal) && !Array.isArray(v) && typeof (v as { toFixed?: unknown }).toFixed !== 'function';

/** Values on their way into SQL: bigint → number (paise fit a JS safe integer), Decimal → string. */
function toDb(v: unknown, c?: PgColumn): unknown {
  if (typeof v === 'bigint') return Number(v);
  if (v instanceof Decimal) return v.toString();
  if (c instanceof PgNumeric && typeof v === 'number') return String(v);
  return v;
}
/** Values coming out of SQL: numeric → Decimal (as Prisma returns). */
function fromDb(def: ModelDef, row: Row): Row {
  const cols = columnsOf(def.table);
  for (const [k, c] of Object.entries(cols)) {
    if (c instanceof PgNumeric && row[k] != null && !(row[k] instanceof Decimal)) row[k] = new Decimal(row[k] as string);
  }
  if ('firmId' in row) row.organisationId = row.firmId;
  return row;
}

// ------------------------------------------------------------------ where

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);
const FALSE = sql`false`;
const TRUE = sql`true`;

function scalarFilter(c: PgColumn, v: unknown): SQL | undefined {
  if (v === undefined) return undefined;
  if (v === null) return isNull(c);
  if (!isPlainObject(v)) return eq(c, toDb(v, c));
  const parts: (SQL | undefined)[] = [];
  const insensitive = v.mode === 'insensitive';
  for (const [op, arg] of Object.entries(v)) {
    if (arg === undefined || op === 'mode') continue;
    switch (op) {
      case 'equals':
        parts.push(arg === null ? isNull(c) : eq(c, toDb(arg, c)));
        break;
      case 'not':
        parts.push(arg === null ? isNotNull(c) : isPlainObject(arg) ? not(scalarFilter(c, arg) ?? TRUE) : or(ne(c, toDb(arg, c)), isNull(c)));
        break;
      case 'in':
        parts.push((arg as unknown[]).length ? inArray(c, (arg as unknown[]).map((x) => toDb(x, c))) : FALSE);
        break;
      case 'notIn':
        parts.push((arg as unknown[]).length ? not(inArray(c, (arg as unknown[]).map((x) => toDb(x, c)))) : TRUE);
        break;
      case 'lt':
        parts.push(lt(c, toDb(arg, c)));
        break;
      case 'lte':
        parts.push(lte(c, toDb(arg, c)));
        break;
      case 'gt':
        parts.push(gt(c, toDb(arg, c)));
        break;
      case 'gte':
        parts.push(gte(c, toDb(arg, c)));
        break;
      case 'contains':
      case 'startsWith':
      case 'endsWith': {
        const s = escapeLike(String(arg));
        const pat = op === 'contains' ? `%${s}%` : op === 'startsWith' ? `${s}%` : `%${s}`;
        parts.push(insensitive ? ilike(c, pat) : like(c, pat));
        break;
      }
      default:
        throw new Error(`Data entry: unsupported filter "${op}"`);
    }
  }
  const p = parts.filter(Boolean) as SQL[];
  return p.length ? and(...p) : undefined;
}

function relFilter(def: ModelDef, t: PgTable, r: Rel, v: unknown): SQL | undefined {
  if (v === undefined) return undefined;
  const target = MODELS[r.model];
  const exists = (w: Where | undefined) => {
    const a = freshAlias(target.table);
    const link = eq(mustCol(target, a, r.foreign), mustCol(def, t, r.local));
    const cond = whereSql(target, a, w ?? {});
    return sql`exists (select 1 from ${fromOf(a)} where ${cond ? and(link, cond) : link})`;
  };
  if (r.kind === 'many') {
    const f = v as { some?: Where; none?: Where; every?: Where };
    const parts: SQL[] = [];
    if (f.some !== undefined) parts.push(exists(f.some));
    if (f.none !== undefined) parts.push(not(exists(f.none)));
    if (f.every !== undefined) parts.push(not(exists({ NOT: f.every })));
    return parts.length ? and(...parts) : undefined;
  }
  if (v === null) return r.kind === 'one' ? isNull(mustCol(def, t, r.local)) : not(exists(undefined));
  const f = v as Where;
  if ('is' in f || 'isNot' in f) {
    const parts: SQL[] = [];
    if (f.is !== undefined) parts.push(f.is === null ? (r.kind === 'one' ? isNull(mustCol(def, t, r.local)) : not(exists(undefined))) : exists(f.is as Where));
    if (f.isNot !== undefined) parts.push(f.isNot === null ? (r.kind === 'one' ? isNotNull(mustCol(def, t, r.local)) : exists(undefined)) : not(exists(f.isNot as Where)));
    return and(...parts);
  }
  return exists(f);
}

function whereSql(def: ModelDef, t: PgTable, w: Where | undefined): SQL | undefined {
  if (!w) return undefined;
  const parts: SQL[] = [];
  for (const [k, v] of Object.entries(w)) {
    if (v === undefined) continue;
    if (k === 'AND') {
      for (const x of Array.isArray(v) ? v : [v]) {
        const s = whereSql(def, t, x as Where);
        if (s) parts.push(s);
      }
      continue;
    }
    if (k === 'OR') {
      const xs = (Array.isArray(v) ? v : [v]).map((x) => whereSql(def, t, x as Where) ?? TRUE);
      parts.push(xs.length ? or(...xs)! : FALSE);
      continue;
    }
    if (k === 'NOT') {
      for (const x of Array.isArray(v) ? v : [v]) {
        const s = whereSql(def, t, x as Where);
        if (s) parts.push(not(s));
      }
      continue;
    }
    const r = def.rel[k];
    if (r) {
      const s = relFilter(def, t, r, v);
      if (s) parts.push(s);
      continue;
    }
    const c = col(def, t, k);
    if (c) {
      const s = scalarFilter(c, v);
      if (s) parts.push(s);
      continue;
    }
    // Compound unique input, e.g. { tallyCompanyId_name: { tallyCompanyId, name } }.
    if (k.includes('_') && isPlainObject(v)) {
      const s = whereSql(def, t, v);
      if (s) parts.push(s);
      continue;
    }
    throw new Error(`Data entry: unknown field "${k}" in where`);
  }
  return parts.length ? and(...parts) : undefined;
}

// ------------------------------------------------------------------ orderBy

function orderSql(def: ModelDef, t: PgTable, ob: unknown): SQL[] {
  if (!ob) return [];
  const list = Array.isArray(ob) ? ob : [ob];
  const out: SQL[] = [];
  for (const o of list as Record<string, unknown>[]) {
    for (const [k, v] of Object.entries(o)) {
      if (v === undefined) continue;
      const r = def.rel[k];
      if (r && r.kind === 'one') {
        const target = MODELS[r.model];
        const a = freshAlias(target.table);
        for (const [tk, tv] of Object.entries(v as Record<string, unknown>)) {
          const dir = (typeof tv === 'string' ? tv : (tv as { sort: string }).sort) === 'desc' ? 'desc' : 'asc';
          const sub = sql`(select ${mustCol(target, a, tk)} from ${fromOf(a)} where ${eq(mustCol(target, a, r.foreign), mustCol(def, t, r.local))})`;
          out.push(dir === 'desc' ? sql`${sub} desc` : sql`${sub} asc`);
        }
        continue;
      }
      const c = mustCol(def, t, k);
      const spec = typeof v === 'string' ? { sort: v } : (v as { sort: string; nulls?: 'first' | 'last' });
      const base = spec.sort === 'desc' ? desc(c) : asc(c);
      out.push(spec.nulls ? sql`${base} nulls ${sql.raw(spec.nulls)}` : base);
    }
  }
  return out;
}

// ------------------------------------------------------------------ select / include shaping

interface FindArgs {
  where?: Where;
  select?: Record<string, unknown>;
  include?: Record<string, unknown>;
  orderBy?: unknown;
  take?: number;
  skip?: number;
}

async function shape(def: ModelDef, rows: Row[], args: { select?: Record<string, unknown>; include?: Record<string, unknown> }): Promise<Row[]> {
  const spec = args.select ?? args.include;
  if (!spec) return rows;
  const relKeys = Object.keys(spec).filter((k) => spec[k] && (def.rel[k] || k === '_count'));
  for (const k of relKeys) {
    if (k === '_count') {
      const cs = (spec._count as { select?: Record<string, unknown> }).select ?? {};
      for (const row of rows) row._count = {};
      for (const [rk, rv] of Object.entries(cs)) {
        if (!rv) continue;
        const r = def.rel[rk]!;
        const target = MODELS[r.model];
        const ids = [...new Set(rows.map((x) => x[r.local]).filter((x) => x != null))];
        const counts = new Map<unknown, number>();
        if (ids.length) {
          const fk = mustCol(target, target.table, r.foreign);
          const extra = isPlainObject(rv) ? whereSql(target, target.table, (rv as { where?: Where }).where) : undefined;
          const res = await tx()
            .select({ k: fk, n: sql<number>`count(*)::int` })
            .from(target.table)
            .where(and(inArray(fk, ids), extra))
            .groupBy(fk);
          for (const x of res) counts.set(x.k, x.n);
        }
        for (const row of rows) (row._count as Row)[rk] = counts.get(row[r.local]) ?? 0;
      }
      continue;
    }
    const r = def.rel[k]!;
    const sub = spec[k] === true ? {} : (spec[k] as FindArgs);
    const target = MODELS[r.model];
    const keys = [...new Set(rows.map((x) => x[r.local]).filter((x) => x != null))];
    if (r.kind === 'many' && (sub.take !== undefined || sub.skip !== undefined)) {
      for (const row of rows) {
        row[k] = row[r.local] == null ? [] : await findMany(target, { ...sub, where: { ...(sub.where ?? {}), [r.foreign]: row[r.local] } }, true);
      }
      continue;
    }
    // The foreign key must be present to group the children back onto their parents.
    const subSel = sub.select ? { ...sub.select, [r.foreign]: true } : undefined;
    const children = keys.length ? await findMany(target, { ...sub, select: subSel, where: { ...(sub.where ?? {}), [r.foreign]: { in: keys } } }, true) : [];
    const by = new Map<unknown, Row[]>();
    for (const ch of children) {
      const key = ch[r.foreign];
      const list = by.get(key);
      if (list) list.push(ch);
      else by.set(key, [ch]);
    }
    const strip = (ch: Row) => {
      if (sub.select && !sub.select[r.foreign]) {
        const { [r.foreign]: _drop, ...rest } = ch;
        return rest;
      }
      return ch;
    };
    for (const row of rows) {
      const list = by.get(row[r.local]) ?? [];
      row[k] = r.kind === 'many' ? list.map(strip) : list[0] ? strip(list[0]) : null;
    }
  }
  if (args.select) {
    return rows.map((row) => {
      const o: Row = {};
      for (const [k, v] of Object.entries(args.select!)) if (v) o[k] = k === 'organisationId' ? row.firmId : row[k];
      return o;
    });
  }
  return rows;
}

async function findMany(def: ModelDef, args: FindArgs = {}, _nested = false): Promise<Row[]> {
  const t = def.table;
  let q = tx().select().from(t).$dynamic();
  const w = whereSql(def, t, args.where);
  if (w) q = q.where(w);
  const ob = orderSql(def, t, args.orderBy);
  if (ob.length) q = q.orderBy(...ob);
  if (args.take !== undefined) q = q.limit(Math.abs(args.take));
  if (args.skip) q = q.offset(args.skip);
  const rows = ((await q) as Row[]).map((r) => fromDb(def, r));
  return shape(def, rows, args);
}

// ------------------------------------------------------------------ writes

function insertValues(def: ModelDef, data: Row): Row {
  const cols = columnsOf(def.table);
  const out: Row = {};
  for (const [k0, v] of Object.entries(data)) {
    if (v === undefined) continue;
    const k = FIELD_ALIAS[k0] ?? k0;
    if (def.rel[k0]) throw new Error(`Data entry: nested write "${k0}" is not supported`);
    if (!(k in cols)) throw new Error(`Data entry: unknown field "${k0}" in data`);
    out[k] = toDb(v, cols[k]);
  }
  if ('firmId' in cols && out.firmId === undefined) out.firmId = currentCtx().firmId;
  return out;
}

function updateSet(def: ModelDef, data: Row): Row {
  const cols = columnsOf(def.table);
  const out: Row = {};
  for (const [k0, v] of Object.entries(data)) {
    if (v === undefined) continue;
    const k = FIELD_ALIAS[k0] ?? k0;
    if (!(k in cols)) throw new Error(`Data entry: unknown field "${k0}" in data`);
    const c = cols[k]!;
    if (isPlainObject(v)) {
      const op = v as { increment?: number; decrement?: number; set?: unknown };
      if (op.set !== undefined) out[k] = toDb(op.set, c);
      else if (op.increment !== undefined) out[k] = sql`${c} + ${toDb(op.increment, c)}`;
      else if (op.decrement !== undefined) out[k] = sql`${c} - ${toDb(op.decrement, c)}`;
      else out[k] = v; // jsonb object
    } else out[k] = toDb(v, c);
  }
  // $onUpdate does not run for an empty set; keep updated_at honest when anything changes.
  if ('updatedAt' in cols && out.updatedAt === undefined && Object.keys(out).length) out.updatedAt = new Date();
  return out;
}

class NotFoundError extends Error {
  code = 'P2025';
}

function delegate(name: ModelName) {
  const def = MODELS[name];
  const t = def.table;
  const idCol = () => mustCol(def, t, 'id');
  const reshape = async (row: Row | undefined, args: { select?: Record<string, unknown>; include?: Record<string, unknown> }) =>
    row ? (await shape(def, [fromDb(def, row)], args))[0]! : row;

  const api = {
    findMany: (args: FindArgs = {}) => findMany(def, args),
    async findFirst(args: FindArgs = {}) {
      const rows = await findMany(def, { ...args, take: 1 });
      return rows[0] ?? null;
    },
    async findFirstOrThrow(args: FindArgs = {}) {
      const r = await api.findFirst(args);
      if (!r) throw new NotFoundError(`No ${name} found`);
      return r;
    },
    findUnique: (args: FindArgs) => api.findFirst(args),
    findUniqueOrThrow: (args: FindArgs) => api.findFirstOrThrow(args),
    async count(args: { where?: Where } = {}) {
      const w = whereSql(def, t, args.where);
      const [r] = await tx()
        .select({ n: sql<number>`count(*)::int` })
        .from(t)
        .where(w ?? TRUE);
      return r?.n ?? 0;
    },
    async create(args: { data: Row; select?: Record<string, unknown>; include?: Record<string, unknown> }) {
      const [row] = (await tx().insert(t).values(insertValues(def, args.data)).returning()) as Row[];
      return reshape(row, args);
    },
    async createMany(args: { data: Row[] | Row; skipDuplicates?: boolean }) {
      const list = (Array.isArray(args.data) ? args.data : [args.data]).map((d) => insertValues(def, d));
      if (!list.length) return { count: 0 };
      const q = tx().insert(t).values(list);
      const res = (await (args.skipDuplicates ? q.onConflictDoNothing() : q).returning({ id: idCol() })) as Row[];
      return { count: res.length };
    },
    async update(args: { where: Where; data: Row; select?: Record<string, unknown>; include?: Record<string, unknown> }) {
      const w = whereSql(def, t, args.where);
      const set = updateSet(def, args.data);
      let row: Row | undefined;
      if (Object.keys(set).length) [row] = (await tx().update(t).set(set).where(w ?? FALSE).returning()) as Row[];
      else [row] = (await tx().select().from(t).where(w ?? FALSE).limit(1)) as Row[];
      if (!row) throw new NotFoundError(`No ${name} found to update`);
      return reshape(row, args);
    },
    async updateMany(args: { where?: Where; data: Row }) {
      const set = updateSet(def, args.data);
      if (!Object.keys(set).length) return { count: 0 };
      const res = (await tx()
        .update(t)
        .set(set)
        .where(whereSql(def, t, args.where) ?? TRUE)
        .returning({ id: idCol() })) as Row[];
      return { count: res.length };
    },
    async upsert(args: { where: Where; create: Row; update: Row; select?: Record<string, unknown>; include?: Record<string, unknown> }) {
      const existing = await api.findFirst({ where: args.where });
      if (existing) return api.update({ where: { id: existing.id }, data: args.update, select: args.select, include: args.include });
      return api.create({ data: args.create, select: args.select, include: args.include });
    },
    async delete(args: { where: Where }) {
      const [row] = (await tx()
        .delete(t)
        .where(whereSql(def, t, args.where) ?? FALSE)
        .returning()) as Row[];
      if (!row) throw new NotFoundError(`No ${name} found to delete`);
      return fromDb(def, row);
    },
    async deleteMany(args: { where?: Where } = {}) {
      const res = (await tx()
        .delete(t)
        .where(whereSql(def, t, args.where) ?? TRUE)
        .returning({ id: idCol() })) as Row[];
      return { count: res.length };
    },
    async aggregate(args: { where?: Where; _sum?: Record<string, boolean>; _count?: true | Record<string, boolean>; _min?: Record<string, boolean>; _max?: Record<string, boolean> }) {
      const sel: Record<string, SQL> = {};
      for (const [fn, spec] of [
        ['_sum', args._sum],
        ['_min', args._min],
        ['_max', args._max],
      ] as const) {
        for (const [k, on] of Object.entries(spec ?? {})) if (on) sel[`${fn}.${k}`] = sql`${sql.raw(fn.slice(1))}(${mustCol(def, t, k)})`;
      }
      if (args._count) sel['_count._all'] = sql`count(*)::int`;
      const [r] = (await tx()
        .select(sel)
        .from(t)
        .where(whereSql(def, t, args.where) ?? TRUE)) as Row[];
      return unflattenAgg(r ?? {}, args._count === true);
    },
    async groupBy(args: { by: string[]; where?: Where; _sum?: Record<string, boolean>; _count?: true | Record<string, boolean>; _min?: Record<string, boolean>; _max?: Record<string, boolean>; orderBy?: unknown }) {
      const sel: Record<string, SQL | PgColumn> = {};
      const byCols = args.by.map((k) => mustCol(def, t, k));
      args.by.forEach((k, i) => (sel[k] = byCols[i]!));
      for (const [fn, spec] of [
        ['_sum', args._sum],
        ['_min', args._min],
        ['_max', args._max],
      ] as const) {
        for (const [k, on] of Object.entries(spec ?? {})) if (on) sel[`${fn}.${k}`] = sql`${sql.raw(fn.slice(1))}(${mustCol(def, t, k)})`;
      }
      if (args._count) {
        if (args._count === true) sel['_count._all'] = sql`count(*)::int`;
        else for (const [k, on] of Object.entries(args._count)) if (on) sel[`_count.${k}`] = k === '_all' ? sql`count(*)::int` : sql`count(${mustCol(def, t, k)})::int`;
      }
      let q = tx()
        .select(sel)
        .from(t)
        .where(whereSql(def, t, args.where) ?? TRUE)
        .groupBy(...byCols)
        .$dynamic();
      const ob = orderSql(def, t, args.orderBy);
      if (ob.length) q = q.orderBy(...ob);
      return ((await q) as Row[]).map((r) => unflattenAgg(r, args._count === true));
    },
  };
  return api;
}

/** { '_sum.amountPaise': '123' } → { _sum: { amountPaise: 123 } } — sums of bigint come back as strings. */
function unflattenAgg(r: Row, countIsNumber: boolean): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(r)) {
    const dot = k.indexOf('.');
    if (dot < 0) {
      out[k] = v;
      continue;
    }
    const fn = k.slice(0, dot);
    const field = k.slice(dot + 1);
    const bucket = (out[fn] ??= {}) as Row;
    bucket[field] = v == null ? null : typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v;
  }
  for (const fn of ['_sum', '_min', '_max'] as const) if (out[fn] === undefined) delete out[fn];
  if (countIsNumber && out._count) out._count = (out._count as Row)._all;
  return out;
}

// ------------------------------------------------------------------ the client

/* eslint-disable @typescript-eslint/no-explicit-any -- rows are shaped at run time by select/include, as in Prisma */
interface Delegate {
  findMany(args?: any): Promise<any[]>;
  findFirst(args?: any): Promise<any>;
  findFirstOrThrow(args?: any): Promise<any>;
  findUnique(args: any): Promise<any>;
  findUniqueOrThrow(args: any): Promise<any>;
  count(args?: any): Promise<number>;
  create(args: any): Promise<any>;
  createMany(args: any): Promise<{ count: number }>;
  update(args: any): Promise<any>;
  updateMany(args: any): Promise<{ count: number }>;
  upsert(args: any): Promise<any>;
  delete(args: any): Promise<any>;
  deleteMany(args?: any): Promise<{ count: number }>;
  aggregate(args: any): Promise<any>;
  groupBy(args: any): Promise<any[]>;
}
/* eslint-enable @typescript-eslint/no-explicit-any */
type Client = { [K in ModelName]: Delegate } & {
  $transaction<T>(fn: (tx: Client) => Promise<T>): Promise<T>;
};

const delegates = Object.fromEntries((Object.keys(MODELS) as ModelName[]).map((n) => [n, delegate(n) as unknown as Delegate])) as Record<ModelName, Delegate>;

export const prisma: Client = {
  ...delegates,
  /** Nested transaction = savepoint: all-or-nothing, like Prisma's interactive transaction. */
  async $transaction<T>(fn: (tx: Client) => Promise<T>): Promise<T> {
    const ctx = currentCtx();
    return ctx.tx.transaction((inner) => store.run({ ...ctx, tx: inner }, () => fn(prisma)));
  },
};

/** Transaction client type, as `Prisma.TransactionClient` in the AuditOS code. */
export type TxClient = Client;

/** Serialise a read-max-then-insert number allocation (transaction-scoped advisory lock). */
export async function lockSequence(_tx: unknown, name: string): Promise<void> {
  await tx().execute(sql`select pg_advisory_xact_lock(hashtext(${name}))`);
}

/** Raw SQL escape hatch for the few places that read LedgerLens tables (clients, users, audit_log). */
export const rawTx = () => tx();

export const isNotFound = (e: unknown) => e instanceof NotFoundError;

/* The Prisma type/value names the AuditOS code refers to. */
/* eslint-disable @typescript-eslint/no-namespace, @typescript-eslint/no-explicit-any */
export type PrismaClient = Client;
export namespace Prisma {
  export const Decimal = DecimalJs;
  export type Decimal = DecimalJs;
  export type TransactionClient = Client;
  export type InputJsonValue = unknown;
  export type BookkeepingImportMappingGetPayload<_T = unknown> = any;
}
/* eslint-enable @typescript-eslint/no-namespace, @typescript-eslint/no-explicit-any */
