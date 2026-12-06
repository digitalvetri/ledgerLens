'use client';
import * as React from 'react';
import Link from 'next/link';
import { Share2 } from 'lucide-react';
import { Button, Card } from '@ledgerlens/ui';
import { ShareWithClientDialog } from './share-with-client';

/** Bookkeeping → Report: "Share with client" opens the client's one live link (Copy · Turn off link · New link). */
export function ReportTab({ clientId, clientName, canShare }: { clientId: string; clientName: string; canShare: boolean }) {
  const [open, setOpen] = React.useState(false);
  return (
    <Card className="flex max-w-2xl flex-col gap-4 p-5">
      <div>
        <h2 className="text-lg font-medium">Share a report with {clientName}</h2>
        <p className="mt-1 text-sm text-text-2">
          The client opens one link, without logging in, to see their bank transactions and which ones still need proof, and — when they have cash — their Cash Book: opening cash, cash received and spent, and cash in hand. It always shows the latest numbers.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {canShare ? (
          <Button variant="accent" className="min-h-11" onClick={() => setOpen(true)}>
            <Share2 size={15} /> Share with client
          </Button>
        ) : (
          <p className="text-sm text-text-3">Your role can view reports but not share them.</p>
        )}
        <Link className="text-sm underline" href="/reports">All shared reports</Link>
      </div>
      {open ? <ShareWithClientDialog clientId={clientId} clientName={clientName} onClose={() => setOpen(false)} /> : null}
    </Card>
  );
}
