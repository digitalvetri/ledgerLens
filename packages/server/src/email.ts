import nodemailer from 'nodemailer';
import { Resend } from 'resend';
import { logger } from './logger';

export interface Mail {
  to: string[];
  subject: string;
  html: string;
  text?: string;
}

/** A firm's own email sender (Settings → API keys). When absent, platform email is used. */
export interface FirmSender {
  resendKey: string;
  from: string;
}

/**
 * Email adapter. With a firm sender, mail goes through the firm's own Resend account; otherwise the platform
 * provider (EMAIL_PROVIDER: resend | smtp for local Mailpit | log).
 */
export async function sendEmail(m: Mail, sender?: FirmSender | null): Promise<{ id: string | null }> {
  const from = sender?.from ?? process.env.EMAIL_FROM ?? 'LedgerLens <no-reply@ledgerlens.in>';
  const provider = sender ? 'resend' : (process.env.EMAIL_PROVIDER ?? 'log');
  if (!m.to.length) return { id: null };
  if (provider === 'resend') {
    const r = await new Resend(sender?.resendKey ?? process.env.RESEND_API_KEY).emails.send({ from, to: m.to, subject: m.subject, html: m.html, text: m.text });
    if (r.error) throw new Error(`resend: ${r.error.message}`);
    return { id: r.data?.id ?? null };
  }
  if (provider === 'smtp') {
    const t = nodemailer.createTransport(process.env.SMTP_URL ?? 'smtp://localhost:1025');
    const info = await t.sendMail({ from, to: m.to, subject: m.subject, html: m.html, text: m.text });
    return { id: info.messageId };
  }
  logger.info({ to: m.to, subject: m.subject }, 'email (log provider)');
  return { id: null };
}
