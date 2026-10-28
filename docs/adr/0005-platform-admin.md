# ADR 0005 — Platform admin: complete user & firm management (/admin)

**Status:** accepted (owner request, 2026-10-28) · extends spec §14.12

Two separate levels of administration:

| Level | Who | Where | Manages |
|---|---|---|---|
| Platform admin | LedgerLens operators (user `role = 'admin'`) | `/admin` | every user and firm |
| Firm owner/admin | a firm's own staff (membership role) | Settings → Members & roles | that firm's members only |

**Platform admins** are users with `role = 'admin'` (Better Auth admin plugin). Emails in `SUPERADMIN_EMAILS` are
promoted to that role automatically on sign-in/first admin visit (bootstrap). After that, admins grant or revoke the
role from the UI. Non-admins get a 404 for every `/admin` page and `/api/admin/*` route.

`/admin` sections:
- **Overview** — users, firms, connected WhatsApp numbers, screenshots read this month, recent admin activity.
- **Users** — search/filter (admins, banned, not in any firm); create user (with a password, or email them a
  set-password link; optionally add to a firm with a role); per user: edit name/email (login ID), platform role,
  ban (with reason/duration — signs them out, blocks sign-in) / unban, set password, email a reset link,
  sign out everywhere (session list), firm memberships (add, change role, remove), delete.
- **Firms** — search, create a firm for an existing user (owner); per firm: rename, members (add existing user by email,
  change role, remove), licence suspend/reactivate, AI-key status, usage, read-only "view as", delete (type the name
  to confirm; removes all data and stored files).
- **Audit log** — every platform action (`audit_log` rows with `firm_id` null, written via `ll_platform_audit`).
  Member changes are also written to the affected firm's own audit log.
- **System** — queues, Bull Board, feature flags.

Guards: a firm always keeps at least one active owner (demote/remove/delete blocked otherwise); admins can't ban,
demote or delete themselves; firm deletion requires the exact name. Cross-firm reads use narrow SECURITY DEFINER
functions; per-firm writes run under that firm's RLS context (`withFirm`).
