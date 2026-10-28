'use client';
import { useRouter } from 'next/navigation';
import { Card } from '@ledgerlens/ui';
import { TxnDetail, type TxnDetailData } from '@/components/txn/detail';

export function TxnDetailClient({ data, canEdit, presets }: { data: TxnDetailData; canEdit: boolean; presets: string[] }) {
  const router = useRouter();
  return (
    <Card className="p-4 sm:p-6">
      <TxnDetail data={data} canEdit={canEdit} presets={presets} layout="split" onChanged={() => router.refresh()} />
    </Card>
  );
}
