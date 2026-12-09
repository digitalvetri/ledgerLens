import { PageSkeleton } from '@ledgerlens/modules/shared/ui/page-skeleton';

/** §14.13 skeleton. Not on /t/[id]: there notFound() must decide the HTTP status before streaming (404, never 200). */
export default PageSkeleton;
