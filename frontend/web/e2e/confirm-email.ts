import type { APIRequestContext } from '@playwright/test';

const MAILPIT = process.env.E2E_MAILPIT_URL ?? 'http://localhost:18025';

/** Opens the "Confirm your email" link sent to a new account; the context (or page request) is then signed in. */
export async function confirmEmail(ctx: APIRequestContext, email: string) {
  for (let i = 0; i < 20; i++) {
    const found = (await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${email}" subject:"Confirm your email"`)}`)).json()) as { messages: { ID: string }[] };
    if (found.messages?.[0]) {
      const m = (await (await fetch(`${MAILPIT}/api/v1/message/${found.messages[0].ID}`)).json()) as { Text: string };
      const url = /https?:\/\/\S*\/verify-email\?[^\s)\]>]+/.exec(m.Text)?.[0];
      if (!url) throw new Error('no confirmation link in the email');
      return ctx.get(url, { maxRedirects: 0 });
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no confirmation email for ${email}`);
}
