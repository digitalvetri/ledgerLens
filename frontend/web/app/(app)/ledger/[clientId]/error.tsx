'use client';
import { useEffect } from 'react';
import Link from 'next/link';
import { Button, Card, EmptyState } from '@ledgerlens/ui';

/** Books error state: what happened and what to do next. */
export default function BooksError({ error, retry, reset }: { error: Error & { digest?: string }; retry?: () => void; reset?: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <Card>
      <EmptyState
        title="These books couldn't load"
        body={
          <>
            Your entries are safe. Try again, or go back to all books and open the client again.
            {error.digest ? <> Reference <span className="num">{error.digest}</span>.</> : null}
          </>
        }
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Button variant="secondary" onClick={() => (retry ?? reset)?.()}>Try again</Button>
            <Link href="/ledger" className="inline-flex h-11 items-center rounded-[var(--radius-sm)] px-4 text-sm font-medium text-text-2 hover:bg-surface-2">Back to Books</Link>
          </div>
        }
      />
    </Card>
  );
}
