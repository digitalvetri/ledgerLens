import { route } from '../../../../../../shared/server/context'
import { apiOwner } from '../../../../../../owner/server/owner'
import { createOwnerOrder, listOwnerOrders } from '../../../../ownerOrders'

/** User login: their purchase orders, with what is billed and left. */
export const GET = route(async () => Response.json(await listOwnerOrders(await apiOwner())))

/** User login: write a purchase order. */
export const POST = route(async (req: Request) => Response.json(await createOwnerOrder(await apiOwner('review'), await req.json()), { status: 201 }))
