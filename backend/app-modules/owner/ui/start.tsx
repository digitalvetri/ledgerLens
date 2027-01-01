'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { LogOut } from 'lucide-react';
import { Button, Card } from '@ledgerlens/ui';
import { BrandMark } from '../../shared/ui/brand-mark';
import { signOutAndLeave } from '../../shared/ui/shell/side-nav';
import type { OwnerKanakku } from '../server/kanakku';
import { ConnectResult, RightBusiness, useKanakku } from './kanakku-card';

/** User login · the only screen while Kanakku is not connected: one button, and Sign out. Then the app opens. */
export function OwnerStart({ initial, result }: { initial: NonNullable<OwnerKanakku>; result?: string }) {
  const { k, busy, err, connect, act } = useKanakku(initial), router = useRouter();
  React.useEffect(() => { if (k.status === 'active') router.refresh(); }, [k.status, router]);
  const again = k.status === 'disconnected' || k.status === 'reconnect';
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-6 px-4 py-10">
      <div className="flex justify-center"><BrandMark /></div>
      <Card className="p-6 sm:p-8">
        <h1 className="text-xl font-semibold">{again ? 'Kanakku is disconnected' : 'Connect Kanakku'}</h1>
        <p className="mt-2 mb-5 text-sm text-text-2">{again ? 'Connect it again to open your books. What is already in them is safe.' : 'Allow it once in Kanakku and scan the QR there. Then your books open here.'}</p>
        <ConnectResult result={result === 'connected' ? undefined : result} />
        {k.confirm ? <RightBusiness k={k} busy={busy} act={act} /> : (
          <Button variant="primary" className="w-full" onClick={() => connect('start')} loading={busy === 'connect'} disabled={!!busy}>Connect Kanakku</Button>
        )}
        {err ? <p role="alert" className="mt-3 text-sm text-bad">{err}</p> : null}
      </Card>
      <div className="flex justify-center"><Button variant="ghost" onClick={signOutAndLeave}><LogOut size={16} /> Sign out</Button></div>
    </main>
  );
}
