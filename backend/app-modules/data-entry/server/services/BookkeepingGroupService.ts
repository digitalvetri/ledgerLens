import { prisma, alive } from '../lib/prisma'
import { ApiError } from '../lib/http'
import type { Session } from '../lib/auth'
import { BookkeepingCompanyService } from './BookkeepingCompanyService'

/**
 * BookkeepingGroupService — the group tree per company. Primary groups
 * (seeded at company creation) can't be deleted; sub-groups can, but
 * only if no active ledgers belong to them.
 *
 * Once any financial year is closed, a group's parent, nature and
 * affects-P&L flag are frozen: each decides which statement (and which
 * line of it) every ledger beneath the group lands on, so changing one
 * would rewrite the closed year's figures. Renames stay allowed.
 */

export interface GroupApi {
  id: string
  name: string
  parent_group_id: string | null
  nature: string
  affects_pl: boolean
  is_primary: boolean
}

export interface GroupTreeNode extends GroupApi {
  children: GroupTreeNode[]
}

function toApi(row: {
  id: string; name: string; parentGroupId: string | null; nature: string;
  affectsPL: boolean; isPrimary: boolean;
}): GroupApi {
  return {
    id: row.id, name: row.name, parent_group_id: row.parentGroupId,
    nature: row.nature, affects_pl: row.affectsPL, is_primary: row.isPrimary,
  }
}

const plOf = (nature: string) => nature === 'income' || nature === 'expenses'
const PL_RULE = 'Income and expense groups always go to Profit & Loss; asset and liability groups never do. Change the nature instead.'

export const BookkeepingGroupService = {
  toApi,

  async list(session: Session, companyId: string): Promise<GroupApi[]> {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    const rows = await prisma.bookkeepingGroup.findMany({
      where: { tallyCompanyId: companyId, ...alive },
      orderBy: [{ isPrimary: 'desc' }, { name: 'asc' }],
    })
    return rows.map(toApi)
  },

  async tree(session: Session, companyId: string): Promise<GroupTreeNode[]> {
    const flat = await BookkeepingGroupService.list(session, companyId)
    const byId = new Map<string, GroupTreeNode>()
    for (const g of flat) byId.set(g.id, { ...g, children: [] })
    const roots: GroupTreeNode[] = []
    for (const g of byId.values()) {
      if (g.parent_group_id && byId.has(g.parent_group_id)) {
        byId.get(g.parent_group_id)!.children.push(g)
      } else {
        roots.push(g)
      }
    }
    return roots
  },

  async create(session: Session, companyId: string, input: {
    name: string
    parentGroupId?: string | null
    nature?: string
    affectsPL?: boolean
  }): Promise<GroupApi> {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    const name = input.name.trim()
    if (!name) throw ApiError.badRequest('Group name is required.')
    const clash = await prisma.bookkeepingGroup.findFirst({
      where: { tallyCompanyId: companyId, name, ...alive },
      select: { id: true },
    })
    if (clash) throw ApiError.conflict('duplicate_name', `A group named "${name}" already exists.`)

    // If parent is set: inherit nature + affectsPL from the parent unless
    // explicitly overridden.
    let nature = input.nature
    let affectsPL = input.affectsPL
    if (input.parentGroupId) {
      const parent = await prisma.bookkeepingGroup.findFirst({
        where: { id: input.parentGroupId, tallyCompanyId: companyId, ...alive },
      })
      if (!parent) throw ApiError.badRequest('Parent group does not belong to this company.')
      if (nature === undefined) nature = parent.nature
      if (affectsPL === undefined) affectsPL = parent.affectsPL
    }
    if (!nature) throw ApiError.badRequest('Nature is required (assets | liabilities | income | expenses).')
    if (!['assets', 'liabilities', 'income', 'expenses'].includes(nature)) {
      throw ApiError.badRequest('Nature must be assets, liabilities, income, or expenses.')
    }
    // Income / expense groups go to P&L, asset / liability groups to the Balance Sheet — never mixed,
    // or the Balance Sheet stops balancing.
    if (affectsPL !== undefined && affectsPL !== plOf(nature)) throw ApiError.badRequest(PL_RULE)
    affectsPL = plOf(nature)
    const row = await prisma.bookkeepingGroup.create({
      data: {
        tallyCompanyId: companyId,
        name,
        parentGroupId: input.parentGroupId ?? null,
        nature,
        affectsPL: affectsPL ?? false,
        isPrimary: false,
      },
    })
    return toApi(row)
  },

  async update(session: Session, companyId: string, groupId: string, patch: {
    name?: string
    parentGroupId?: string | null
    nature?: string
    affectsPL?: boolean
  }): Promise<GroupApi> {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    const existing = await prisma.bookkeepingGroup.findFirst({
      where: { id: groupId, tallyCompanyId: companyId, ...alive },
    })
    if (!existing) throw ApiError.notFound('No such group.')

    const data: Record<string, unknown> = {}
    if (patch.name !== undefined) {
      const name = patch.name.trim()
      if (!name) throw ApiError.badRequest('Group name is required.')
      if (existing.isPrimary && name !== existing.name) {
        throw ApiError.badRequest('Primary group names cannot be changed.')
      }
      const clash = await prisma.bookkeepingGroup.findFirst({
        where: { tallyCompanyId: companyId, name, ...alive, NOT: { id: groupId } },
        select: { id: true },
      })
      if (clash) throw ApiError.conflict('duplicate_name', `A group named "${name}" already exists.`)
      data.name = name
    }
    if (patch.parentGroupId !== undefined) {
      if (existing.isPrimary) throw ApiError.badRequest('Primary groups cannot be re-parented.')
      if (patch.parentGroupId === groupId) throw ApiError.badRequest('A group cannot be its own parent.')
      if (patch.parentGroupId) {
        const parent = await prisma.bookkeepingGroup.findFirst({
          where: { id: patch.parentGroupId, tallyCompanyId: companyId, ...alive },
        })
        if (!parent) throw ApiError.badRequest('Parent group does not belong to this company.')
        // No loops: the new parent may not sit anywhere under this group.
        for (let up: string | null = parent.parentGroupId, hops = 0; up && hops < 100; hops++) {
          if (up === groupId) throw ApiError.badRequest('A group cannot be placed under one of its own sub-groups.')
          const g = await prisma.bookkeepingGroup.findFirst({ where: { id: up, tallyCompanyId: companyId }, select: { parentGroupId: true } })
          up = g?.parentGroupId ?? null
        }
      }
      data.parentGroupId = patch.parentGroupId
    }
    if (patch.nature !== undefined) {
      if (!['assets', 'liabilities', 'income', 'expenses'].includes(patch.nature)) {
        throw ApiError.badRequest('Nature must be assets, liabilities, income, or expenses.')
      }
      if (existing.isPrimary && patch.nature !== existing.nature) {
        throw ApiError.badRequest('The nature of a primary group cannot be changed.')
      }
      data.nature = patch.nature
    }
    // The P&L setting follows the nature (see create).
    if (patch.affectsPL !== undefined) data.affectsPL = patch.affectsPL
    else if (patch.nature !== undefined) data.affectsPL = plOf(patch.nature)

    // Only a real change counts — an edit form re-sending the same values
    // alongside a rename must still go through.
    const changesHistory =
      (data.parentGroupId !== undefined && data.parentGroupId !== existing.parentGroupId) ||
      (data.nature !== undefined && data.nature !== existing.nature) ||
      (data.affectsPL !== undefined && data.affectsPL !== existing.affectsPL)
    if (changesHistory) {
      const closed = await prisma.bookkeepingFinancialYear.findFirst({
        where: { tallyCompanyId: companyId, closed: true }, select: { label: true },
      })
      if (closed) {
        throw ApiError.unprocessable(
          'financial_year_closed',
          `Financial year ${closed.label} is closed. A group's parent, nature and P&L setting decide where its ledgers appear in that year's statements, so they cannot change now — reopen the year first.`,
        )
      }
    }
    if (data.affectsPL !== undefined && data.affectsPL !== plOf(String(data.nature ?? existing.nature))) throw ApiError.badRequest(PL_RULE)

    const updated = await prisma.bookkeepingGroup.update({ where: { id: groupId }, data })
    return toApi(updated)
  },

  async softDelete(session: Session, companyId: string, groupId: string): Promise<void> {
    await BookkeepingCompanyService.requireOwned(session, companyId)
    const existing = await prisma.bookkeepingGroup.findFirst({
      where: { id: groupId, tallyCompanyId: companyId, ...alive },
    })
    if (!existing) throw ApiError.notFound('No such group.')
    if (existing.isPrimary) throw ApiError.badRequest('Primary groups cannot be deleted.')
    const ledgerCount = await prisma.bookkeepingLedger.count({
      where: { groupId, ...alive },
    })
    if (ledgerCount > 0) {
      throw ApiError.badRequest(`Cannot delete: ${ledgerCount} ledger(s) belong to this group.`)
    }
    const childCount = await prisma.bookkeepingGroup.count({
      where: { parentGroupId: groupId, ...alive },
    })
    if (childCount > 0) {
      throw ApiError.badRequest(`Cannot delete: ${childCount} sub-group(s) belong to this group.`)
    }
    await prisma.bookkeepingGroup.update({ where: { id: groupId }, data: { deletedAt: new Date() } })
  },
}
