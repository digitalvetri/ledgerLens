'use client';
import * as React from 'react';
import Link from 'next/link';
import { ArrowDownLeft, ArrowUpRight, Banknote, HelpCircle, Landmark, Receipt, Send, TrendingUp, Users, Wallet } from 'lucide-react';
import { Amount, Banner, ButtonLink, Card, PageHeader, Skeleton, Stat } from '@ledgerlens/ui';
import { useFresh } from './fresh';
import { api } from '../../shared/ui/fetch';
import { RecentSends } from './recent-sends';

type Summary = {
  ready: boolean;
  month: string;
  yearLabel: string | null;
  moneyInPaise: number;
  moneyOutPaise: number;
  profitMonthPaise: number;
  profitYearPaise: number;
  bankPaise: number;
  cashPaise: number;
  gstPayablePaise: number;
  gstCreditPaise: number;
  receivablePaise: number;
  payablePaise: number;
};

const monthName = (iso: string) => new Date(`${iso}T00:00:00+05:30`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });

/** User login · Home: the few numbers that matter, from the books kept in the background. */
export function OwnerHome({ firstName, questions, paused = false, kanakkuLost = false }: { firstName: string; questions: number; paused?: boolean; kanakkuLost?: boolean }) {
  const [s, setS] = React.useState<Summary | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const load = React.useCallback(() => { api<Summary>('/api/my/summary').then((r) => { setS(r); setErr(null); }, (e: Error) => setErr(e.message)); }, []);
  React.useEffect(load, [load]);
  useFresh(load);
  return (
    <>
      <PageHeader
        title={`Hello, ${firstName}`}
        meta={s?.ready ? `${monthName(s.month)}${s.yearLabel ? ` · Year ${s.yearLabel}` : ''}` : 'Your accounts at a glance'}
        actions={<ButtonLink href="/my/send" variant="primary"><Send size={16} /> Send bills or statements</ButtonLink>}
      />
      {questions > 0 ? (
        <Banner tone="warn" className="mb-5" action={<ButtonLink href="/my/questions" size="sm">Answer now</ButtonLink>}>
          <span className="inline-flex items-center gap-2"><HelpCircle size={16} /> {questions === 1 ? '1 question needs' : `${questions} questions need`} your answer.</span>
        </Banner>
      ) : null}
      {kanakkuLost ? <Banner tone="warn" className="mb-5" action={<ButtonLink href="/my/settings" size="sm">Reconnect</ButtonLink>}>Kanakku is disconnected. Reconnect to get new data.</Banner> : null}
      {paused ? <Banner tone="warn" className="mb-5">Reading is paused for your account. What you send is kept safely and will be read once your admin turns reading on.</Banner> : null}
      {err ? <Banner tone="bad" className="mb-5">{err}</Banner> : null}
      {!s && !err ? (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-28" />)}</div>
      ) : s && !s.ready ? (
        <Card className="p-6">
          <h2 className="text-lg font-semibold">Your accounts will appear here</h2>
          <p className="mt-1 text-sm text-text-2">Send your bills, payment screenshots and bank statements. Each one is read and put in your books on its own.</p>
          <div className="mt-4"><ButtonLink href="/my/send" variant="primary"><Send size={16} /> Send now</ButtonLink></div>
        </Card>
      ) : s ? (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Money in this month" value={<Amount paise={s.moneyInPaise} />} icon={<ArrowDownLeft size={16} />} tone="green" />
          <Stat label="Money out this month" value={<Amount paise={s.moneyOutPaise} />} icon={<ArrowUpRight size={16} />} tone="rose" />
          <Stat
            label={s.profitMonthPaise >= 0 ? 'Profit this month' : 'Loss this month'}
            value={<Amount paise={Math.abs(s.profitMonthPaise)} />}
            sub={<>This year: <Amount paise={s.profitYearPaise} /></>}
            icon={<TrendingUp size={16} />}
            accent
          />
          <Stat label="Bank balance" value={<Amount paise={s.bankPaise} />} icon={<Landmark size={16} />} tone="sky" />
          <Stat label="Cash in hand" value={<Amount paise={s.cashPaise} />} icon={<Wallet size={16} />} tone="amber" />
          <Stat
            label={s.gstCreditPaise > 0 && !s.gstPayablePaise ? 'GST credit available' : 'GST to pay'}
            value={<Amount paise={s.gstCreditPaise > 0 && !s.gstPayablePaise ? s.gstCreditPaise : s.gstPayablePaise} />}
            sub="This year so far"
            icon={<Receipt size={16} />}
          />
          <Stat label="Others owe me" value={<Amount paise={s.receivablePaise} />} icon={<Users size={16} />} tone="green" />
          <Stat label="I owe others" value={<Amount paise={s.payablePaise} />} icon={<Banknote size={16} />} tone="rose" />
        </div>
      ) : null}
      <div className="mt-8">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-base font-semibold">What you sent lately</h2>
          <Link href="/my/send" className="text-sm text-gold-ink hover:underline">Send more</Link>
        </div>
        <RecentSends />
      </div>
    </>
  );
}
