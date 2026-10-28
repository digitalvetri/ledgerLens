# Runbook — personal data breach (DPDP Act 2023)

1. **Contain** (owner: on-call engineer, within 1 h): rotate `ENCRYPTION_KEY`-protected secrets that may be exposed (Evolution webhook secrets → reconnect instances; `BETTER_AUTH_SECRET` → invalidates sessions), revoke leaked API keys (Anthropic, Razorpay, Resend, S3), block offending IPs at Caddy.
2. **Scope**: from `audit_log` (logins, exports, evidence.view, impersonation) and storage access logs, list affected firms, records and time window. Preserve logs (copy to the backups bucket).
3. **Notify**: affected firms (owners + admins) by email without delay with what happened, data involved, steps taken, contact. Notify the Data Protection Board of India in the prescribed form and timeline. Firms are data fiduciaries for their clients; give them what they need to notify their own clients.
4. **Remediate + review**: root cause, fix, regression test, and a written post-incident review within 7 days.
