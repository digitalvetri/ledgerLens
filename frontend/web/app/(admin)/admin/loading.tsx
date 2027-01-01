import { Skeleton } from '@ledgerlens/ui';

/** Shown the moment an admin section is clicked, until its figures are ready. */
export default function Loading() {
  return (
    <div role="status" aria-label="Loading">
      <Skeleton className="h-8 w-56" />
      <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-36" />)}</div>
      <Skeleton className="mt-6 h-80" />
    </div>
  );
}
