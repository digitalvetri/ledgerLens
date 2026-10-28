'use client';
import { useEffect } from 'react';
import { brand } from '@ledgerlens/config/brand';
import { Button, Card, EmptyState } from '@ledgerlens/ui';

/** §14.13 error state: retry + support link + event id. */
export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <Card>
      <EmptyState
        title="Something went wrong"
        body={
          <>
            This part of the page couldn&apos;t load. Your data is safe. If it keeps happening, email{' '}
            <a className="underline" href={`mailto:${brand.supportEmail}?subject=Error ${error.digest ?? ''}`}>{brand.supportEmail}</a>
            {error.digest ? <> with reference <span className="num">{error.digest}</span></> : null}.
          </>
        }
        action={<Button variant="primary" onClick={reset}>Try again</Button>}
      />
    </Card>
  );
}
