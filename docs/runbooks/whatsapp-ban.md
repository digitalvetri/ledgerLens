# Runbook — WhatsApp number disconnected or banned

1. Admins get an email + global red banner (wa-health cron, every 10 min).
2. Disconnected (phone offline / logged out): Settings → WhatsApp → Reconnect → scan QR.
3. Banned: get a new dedicated SIM, Settings → WhatsApp → Show QR (creates a new instance), add the new number to every client group (as admin where possible), then Clients → Map groups → Refresh. Groups re-map by `group_jid`; history, clients and ledgers are untouched.
4. Captures posted while disconnected are not recoverable from WhatsApp; ask clients to resend (Ask-in-group is unavailable while disconnected).
