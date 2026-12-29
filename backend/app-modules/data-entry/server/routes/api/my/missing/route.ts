import { route } from '../../../../../../shared/server/context';
import { apiOwner } from '../../../../../../owner/server/owner';
import { ownerMissing } from '../../../../ownerMissing';

/** User login: everything the accounts still need. Reads only. */
export const GET = route(async () => Response.json(await ownerMissing(await apiOwner())));
