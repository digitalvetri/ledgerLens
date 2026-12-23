import { route } from '../../../../../../shared/server/context'
import { apiOwner } from '../../../../../../owner/server/owner'
import { ownerReportHtml } from '../../../../ownerBooks'

const EMPTY = `<!doctype html><meta charset="utf-8"><body style="font:15px system-ui,sans-serif;color:#555;display:grid;place-items:center;height:90vh;margin:0;text-align:center"><div><h2 style="color:#222;margin:0 0 6px">Your reports will appear here</h2><p style="margin:0">They are made from what you send. Send your first bills or bank statement.</p></div>`

/** User login: the report of their Books (P&L, Balance Sheet, GST, downloads), shown in a sandboxed frame on /my/reports. */
export const GET = route(async () => {
  const o = await apiOwner()
  const html = await o.db((tx) => ownerReportHtml(tx, o.firmId, o.user.id, o.clientId, o.clientName))
  return new Response(html ?? EMPTY, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'Content-Security-Policy': "sandbox allow-scripts allow-modals allow-downloads allow-popups; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; frame-ancestors 'self'",
      'X-Robots-Tag': 'noindex',
    },
  })
})
