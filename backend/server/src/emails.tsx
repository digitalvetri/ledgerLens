// Explicit React import: workers run this file through tsx, which may use the classic JSX runtime.
import React from 'react';
import { Body, Button, Container, Head, Heading, Hr, Html, Link, Preview, Section, Text } from '@react-email/components';
import { render } from '@react-email/render';
import { brand } from '@ledgerlens/config/brand';

const s = {
  body: { background: '#EEF3FC', fontFamily: 'Inter, system-ui, sans-serif', color: '#121417', margin: 0, padding: '24px 0' },
  card: { background: '#FFFFFF', border: '1px solid #E4E2DC', borderRadius: 10, padding: 28, maxWidth: 520 },
  brand: { fontSize: 16, fontWeight: 700, color: '#1F4FD1', letterSpacing: '0.04em', textTransform: 'uppercase' as const, margin: '0 0 20px' },
  h: { fontSize: 20, fontWeight: 600, margin: '0 0 12px', lineHeight: 1.3 },
  p: { fontSize: 15, lineHeight: 1.55, color: '#4A4E55', margin: '0 0 16px' },
  btn: { background: '#1F4FD1', color: '#FFFFFF', borderRadius: 6, padding: '12px 18px', fontSize: 14, fontWeight: 600, textDecoration: 'none' },
  foot: { fontSize: 12, color: '#7D8189', margin: '16px 0 0' },
};

function Layout({ preview, title, children, cta }: { preview: string; title: string; children: React.ReactNode; cta?: { url: string; label: string } }) {
  return (
    <Html lang="en">
      <Head />
      <Preview>{preview}</Preview>
      <Body style={s.body}>
        <Container style={s.card}>
          <Text style={s.brand}>{brand.name}</Text>
          <Heading as="h1" style={s.h}>
            {title}
          </Heading>
          {children}
          {cta ? (
            <Section style={{ margin: '20px 0 8px' }}>
              <Button href={cta.url} style={s.btn}>
                {cta.label}
              </Button>
            </Section>
          ) : null}
          {cta ? (
            <Text style={s.foot}>
              Or paste this link: <Link href={cta.url}>{cta.url}</Link>
            </Text>
          ) : null}
          <Hr style={{ borderColor: '#E4E2DC', margin: '24px 0 12px' }} />
          <Text style={s.foot}>
            {brand.name} by {brand.owner} · You received this because of activity on your firm account.
          </Text>
        </Container>
      </Body>
    </Html>
  );
}

async function out(subject: string, el: React.ReactElement) {
  return { subject, html: await render(el), text: await render(el, { plainText: true }) };
}

export const emails = {
  auth: (title: string, body: string, url: string, label: string) =>
    out(title, <Layout preview={title} title={title} cta={{ url, label }}><Text style={s.p}>{body}</Text></Layout>),

  /** A client's report link, with the login they open it with (when the firm has set one). */
  clientReport: (p: { firmName: string; clientName: string; url: string; login: { username: string; password: string } | null }) =>
    out(
      `${p.firmName}: your bank report`,
      <Layout preview={`${p.firmName} has shared your report`} title={`${p.firmName}: your bank report`} cta={{ url: p.url, label: 'Open report' }}>
        <Text style={s.p}>
          {p.firmName} has shared the latest bank report for {p.clientName}. Open the link any time to see your transactions and which ones still need a bill or proof.
        </Text>
        {p.login ? (
          <>
            <Text style={{ ...s.p, margin: '0 0 8px' }}>Sign in with:</Text>
            <Text style={{ ...s.p, margin: '0 0 8px' }}>Username: <strong>{p.login.username}</strong></Text>
            <Text style={s.p}>Password: <strong>{p.login.password}</strong></Text>
          </>
        ) : null}
      </Layout>,
    ),

  invite: (p: { firmName: string; inviter: string; role: string; url: string }) =>
    out(
      `You're invited to ${p.firmName} on ${brand.name}`,
      <Layout preview={`Join ${p.firmName}`} title={`Join ${p.firmName}`} cta={{ url: p.url, label: 'Accept invite' }}>
        <Text style={s.p}>
          {p.inviter} invited you to {p.firmName} as {p.role}. The invite expires in 7 days.
        </Text>
      </Layout>,
    ),

  newRegistration: (p: { name: string; email: string; url: string }) =>
    out(
      `New registration: ${p.email}`,
      <Layout preview={`${p.name} signed up`} title="New registration" cta={{ url: p.url, label: 'Open All logins' }}>
        <Text style={s.p}>
          {p.name} ({p.email}) created an account on {brand.name}. You can change or stop their access in Admin → All logins.
        </Text>
      </Layout>,
    ),

  accountApproved: (p: { name: string; url: string }) =>
    out(
      `Your ${brand.name} account is approved`,
      <Layout preview="You can sign in now" title="Account approved" cta={{ url: p.url, label: 'Sign in' }}>
        <Text style={s.p}>Hi {p.name}, your account has been approved. Sign in to set up your organization.</Text>
      </Layout>,
    ),

  memberCreated: (p: { name: string; firmName: string; role: string; url: string; setPassword: boolean }) =>
    out(
      `You've been added to ${p.firmName} on ${brand.name}`,
      <Layout preview={`Your ${brand.name} account`} title={`Welcome to ${p.firmName}`} cta={{ url: p.url, label: p.setPassword ? 'Choose your password' : 'Sign in' }}>
        <Text style={s.p}>
          Hi {p.name}, an account was created for you as {p.role} of {p.firmName}.{p.setPassword ? ' Use the button to choose your password.' : ' Your administrator will share your password.'}
        </Text>
      </Layout>,
    ),

  aiKeyMissing: (p: { firmName: string; url: string; held: number }) =>
    out(
      `Add your AI API key — ${p.held} screenshot${p.held === 1 ? '' : 's'} waiting`,
      <Layout preview="Screenshots are waiting to be read" title="Add your AI API key" cta={{ url: p.url, label: 'Add API key' }}>
        <Text style={s.p}>
          {p.firmName} is receiving screenshots, but no Anthropic API key is saved yet. They are stored safely and will be read automatically as soon as an admin adds the key in Settings → API keys.
        </Text>
      </Layout>,
    ),

  waDisconnected: (p: { firmName: string; phone: string | null; url: string; own?: boolean }) =>
    out(
      `WhatsApp disconnected — captures paused`,
      <Layout preview="Your linked WhatsApp number disconnected" title="WhatsApp disconnected" cta={{ url: p.url, label: 'Reconnect' }}>
        <Text style={s.p}>
          The linked number {p.phone ?? ''} for {p.firmName} is disconnected. Screenshots posted now will not be captured until you reconnect.
          {p.own ? ' You can connect again in Settings.' : ' If the number was banned, link a new dedicated number and add it to the same groups — existing groups re-map automatically.'}
        </Text>
      </Layout>,
    ),

  scheduledExport: (p: { firmName: string; period: string; url: string; files: number }) =>
    out(
      `${p.firmName}: ledgers for ${p.period} are ready`,
      <Layout preview={`${p.files} group files for ${p.period}`} title={`Ledgers for ${p.period}`} cta={{ url: p.url, label: 'Download ZIP' }}>
        <Text style={s.p}>
          Your scheduled export finished: {p.files} group ledger files. The download link requires signing in to {brand.name}.
        </Text>
      </Layout>,
    ),

  /** Platform admins: a nightly backup / restore test / data check needs attention. Plain words, no secrets. */
  dbAlert: (p: { title: string; intro: string; lines: string[]; url: string }) =>
    out(
      `${brand.name}: ${p.title}`,
      <Layout preview={p.intro} title={p.title} cta={{ url: p.url, label: 'Open Database health' }}>
        <Text style={s.p}>{p.intro}</Text>
        {p.lines.map((l, i) => (
          <Text key={i} style={{ ...s.p, margin: '0 0 8px' }}>
            • {l}
          </Text>
        ))}
        <Text style={s.p}>The step-by-step guide is in backend/docs/runbooks/database.md.</Text>
      </Layout>,
    ),
};
