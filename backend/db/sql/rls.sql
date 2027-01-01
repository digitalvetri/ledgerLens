-- §15 tenant isolation. Applied (idempotently) after every drizzle migration by scripts/migrate.ts.
-- The app connects as ll_app (not owner, NOBYPASSRLS). Every request/job runs inside withFirm(), which does
--   select set_config('app.firm_id', $1, true)   -- = SET LOCAL, transaction-scoped
-- Unset firm → current_setting returns '' → nullif → NULL → no rows visible.

create or replace function ll_current_firm() returns uuid
  language sql stable as $$ select nullif(current_setting('app.firm_id', true), '')::uuid $$;
create or replace function ll_current_user() returns text
  language sql stable as $$ select nullif(current_setting('app.user_id', true), '') $$;

do $$
declare t text;
begin
  foreach t in array array['memberships','wa_connections','clients','client_groups','captures','transactions',
    'transaction_edits','bank_mappings','bank_statements','bank_lines','export_schedules','exports',
    'usage_counters','audit_log','bank_accounts','entry_proofs','report_snapshots','share_links',
    'client_documents','document_reads',
    -- Other projects connected over MCP
    'mcp_connections','mcp_items',
    -- A User login's Kanakku (CRM)
    'kanakku_connections','kanakku_records',
    -- Data entry (double-entry books)
    'de_companies','de_import_mappings','de_import_runs','de_client_reports','de_financial_years','de_groups',
    'de_ledgers','de_voucher_types','de_vouchers','de_bank_statement_lines','de_voucher_entries','de_bill_allocations','de_opening_bills',
    'de_voucher_revisions','de_bank_reconciliations','de_bank_categorize_rules','de_tax_rates','de_settings','de_backups',
    'de_capture_postings',
    -- Data entry Inventory + Payroll
    'de_stock_groups','de_stock_categories','de_units','de_godowns','de_stock_items','de_stock_batches','de_stock_openings',
    'de_voucher_items','de_employees','de_pay_heads','de_salary_structure_lines','de_attendance_records','de_payroll_runs',
    'de_payroll_lines','de_payroll_payments','de_payroll_imports',
    -- Order → invoice conversions
    'de_order_conversions',
    -- Tools & Converters
    'tool_documents','tool_document_versions','tool_jobs',
    -- Document formats (statutory documents, quotations, engagement letters, service master)
    'wd_docs','wd_quotations','wd_quotation_items','wd_quotation_work_sections','wd_quotation_work_items',
    'wd_quotation_templates','wd_engagement_letters','wd_engagement_fee_items','wd_service_masters','wd_service_master_items',
    'wd_letterheads']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I no force row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (firm_id = ll_current_firm()) with check (firm_id = ll_current_firm())', t);
  end loop;
end $$;

-- firms: the row whose id is the current firm.
alter table firms enable row level security;
alter table firms no force row level security;
drop policy if exists tenant_isolation on firms;
create policy tenant_isolation on firms using (id = ll_current_firm()) with check (id = ll_current_firm());

-- Append-only tables: the app may insert/select but never update/delete history.
revoke update, delete on transaction_edits from ll_app;
revoke update, delete on audit_log from ll_app;

-- ---------------------------------------------------------------------------------------------------------
-- Narrow, deliberate RLS bypasses for paths that have no firm context yet. Each returns the minimum needed.
-- SECURITY DEFINER runs as the table owner (ll_owner). RLS is enabled but not FORCEd, so the owner is not
-- filtered while ll_app (not owner, NOBYPASSRLS) always is. ll_owner is used only by migrations and these fns.
-- ---------------------------------------------------------------------------------------------------------

-- Which firms does this user belong to? (login → firm switcher)
create or replace function ll_user_memberships(p_user_id text)
returns table (firm_id uuid, firm_name text, firm_slug text, role member_role, status membership_status)
language sql stable security definer set search_path = public as $$
  select m.firm_id, f.name, f.slug, m.role, m.status
  from memberships m join firms f on f.id = m.firm_id
  where m.user_id = p_user_id and m.status = 'active' and f.status <> 'cancelled'
  order by m.created_at
$$;

-- Evolution webhook: connection id → firm + encrypted secret + instance.
create or replace function ll_wa_connection_lookup(p_connection_id uuid)
returns table (firm_id uuid, webhook_secret text, evolution_instance text)
language sql stable security definer set search_path = public as $$
  select firm_id, webhook_secret, evolution_instance from wa_connections where id = p_connection_id
$$;


-- Invite acceptance: token hash → firm (token is the secret).
create or replace function ll_invite_lookup(p_token_hash text)
returns table (membership_id uuid, firm_id uuid, firm_name text, invite_email text, role member_role, expires_at timestamptz)
language sql stable security definer set search_path = public as $$
  select m.id, m.firm_id, f.name, m.invite_email, m.role, m.invite_expires_at
  from memberships m join firms f on f.id = m.firm_id
  where m.invite_token_hash = p_token_hash and m.status = 'invited'
$$;

-- Firm creation at sign-up: there is no firm context yet. Creates firm + owner membership atomically.
create or replace function ll_create_firm(p_name text, p_slug text, p_user_id text)
returns uuid language plpgsql volatile security definer set search_path = public as $$
declare v_firm uuid;
begin
  insert into firms (name, slug) values (p_name, p_slug) returning id into v_firm;
  insert into memberships (firm_id, user_id, role, status) values (v_firm, p_user_id, 'owner', 'active');
  insert into audit_log (firm_id, actor_user_id, action, entity, entity_id) values (v_firm, p_user_id, 'firm.create', 'firm', v_firm::text);
  return v_firm;
end $$;

-- Cron/system jobs iterate firms, then do all real work inside withFirm(firm_id).
create or replace function ll_list_firm_ids(p_include_cancelled boolean default false)
returns setof uuid language sql stable security definer set search_path = public as $$
  select id from firms where p_include_cancelled or status <> 'cancelled' order by created_at
$$;

-- The 15-minute Kanakku fetch: which businesses are due. Ids only; all real work runs inside withFirm(firm_id).
create or replace function ll_kanakku_due()
returns table (firm_id uuid, client_id uuid) language sql stable security definer set search_path = public as $$
  select k.firm_id, k.client_id from kanakku_connections k join firms f on f.id = k.firm_id
  where k.status = 'active' and f.status <> 'cancelled' and (k.retry_at is null or k.retry_at <= now())
$$;
grant execute on function ll_kanakku_due() to ll_app;

-- Super-admin console overview (read-only aggregate). Caller authorization is enforced in the app layer.
-- Dropped first: its columns grew (kind), and a function's result columns cannot change in place.
drop function if exists ll_admin_firm_overview(text);
create or replace function ll_admin_firm_overview(p_period text)
returns table (firm_id uuid, name text, slug text, status firm_status, has_ai_key boolean, captures_processed int,
  ai_calls_haiku int, ai_calls_sonnet int, ai_cost_micro_usd bigint, wa_connected int, wa_total int, members int, created_at timestamptz, kind text)
language sql stable security definer set search_path = public as $$
  -- counted once per table, not once per organization: thousands of organizations open at once
  with w as (select firm_id, count(*) filter (where status = 'connected')::int as up, count(*)::int as n from wa_connections group by firm_id),
  m as (select firm_id, count(*)::int as n from memberships where status = 'active' group by firm_id)
  select f.id, f.name, f.slug, f.status,
    f.anthropic_key_enc is not null or (f.kind = 'user' and exists (select 1 from platform_secrets s where s.key = 'user_ai_key')),
    coalesce(u.captures_processed, 0), coalesce(u.ai_calls_haiku, 0), coalesce(u.ai_calls_sonnet, 0),
    coalesce(u.ai_cost_micro_usd, 0), coalesce(w.up, 0), coalesce(w.n, 0), coalesce(m.n, 0), f.created_at, f.kind
  from firms f left join usage_counters u on u.firm_id = f.id and u.period = p_period
  left join w on w.firm_id = f.id left join m on m.firm_id = f.id
  order by f.created_at desc
$$;


grant execute on all functions in schema public to ll_app;
grant select on feature_flags to ll_app;
revoke insert, update, delete on feature_flags from ll_app;
grant select on platform_secrets to ll_app;
revoke insert, update, delete on platform_secrets from ll_app;

-- Platform secrets arrive already encrypted by the app (authorization: platform admin, checked in the app).
create or replace function ll_admin_set_secret(p_key text, p_value_enc text, p_hint text)
returns void language sql volatile security definer set search_path = public as $$
  insert into platform_secrets (key, value_enc, hint) values (p_key, p_value_enc, p_hint)
  on conflict (key) do update set value_enc = excluded.value_enc, hint = excluded.hint, updated_at = now()
$$;
grant execute on function ll_admin_set_secret(text, text, text) to ll_app;

-- Super-admin console writes (authorization: SUPERADMIN_EMAILS, checked in the app; every call is logged there).
create or replace function ll_admin_set_flag(p_key text, p_enabled boolean, p_description text)
returns void language sql volatile security definer set search_path = public as $$
  insert into feature_flags (key, enabled, description) values (p_key, p_enabled, p_description)
  on conflict (key) do update set enabled = excluded.enabled, description = coalesce(excluded.description, feature_flags.description), updated_at = now()
$$;
create or replace function ll_admin_firm_exists(p_firm uuid)
returns boolean language sql stable security definer set search_path = public as $$ select exists (select 1 from firms where id = p_firm) $$;
grant execute on function ll_admin_set_flag(text, boolean, text), ll_admin_firm_exists(uuid) to ll_app;

-- Super-admin: suspend / reactivate a firm's licence (suspended firms keep capturing but nothing is read).
create or replace function ll_admin_set_firm_status(p_firm uuid, p_status firm_status)
returns void language sql volatile security definer set search_path = public as $$
  update firms set status = p_status, updated_at = now() where id = p_firm
$$;
grant execute on function ll_admin_set_firm_status(uuid, firm_status) to ll_app;

-- ---------------------------------------------------------------------------------------------------------
-- Platform admin (user management). Authorization (platform role) is enforced in the app; these only answer
-- cross-firm questions that tenant RLS deliberately hides.
-- ---------------------------------------------------------------------------------------------------------
-- All firm memberships of one user (any status), for the user detail page.
create or replace function ll_admin_user_memberships(p_user_id text)
returns table (membership_id uuid, firm_id uuid, firm_name text, firm_status firm_status, role member_role, status membership_status, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select m.id, f.id, f.name, f.status, m.role, m.status, m.created_at
  from memberships m join firms f on f.id = m.firm_id where m.user_id = p_user_id order by m.created_at
$$;

-- Firm count + names per user, for the users list.
drop function if exists ll_admin_user_firm_summary();
create function ll_admin_user_firm_summary()
returns table (user_id text, firms int, firm_names text, in_user boolean, in_company boolean)
language sql stable security definer set search_path = public as $$
  select m.user_id, count(*)::int, string_agg(f.name, ', ' order by f.name), bool_or(f.kind = 'user'), bool_or(f.kind <> 'user')
  from memberships m join firms f on f.id = m.firm_id where m.status = 'active' and m.user_id is not null group by m.user_id
$$;

create or replace function ll_admin_platform_stats(p_period text)
returns table (users int, banned int, firms int, suspended int, wa_connected int, captures_month int, ai_cost_micro_usd bigint)
language sql stable security definer set search_path = public as $$
  select (select count(*)::int from "user"), (select count(*)::int from "user" where banned),
    (select count(*)::int from firms), (select count(*)::int from firms where status = 'suspended'),
    (select count(*)::int from wa_connections where status = 'connected'),
    (select coalesce(sum(captures_processed), 0)::int from usage_counters where period = p_period),
    (select coalesce(sum(ai_cost_micro_usd), 0)::bigint from usage_counters where period = p_period)
$$;

-- Admin → User login: one row per User login business. Counts, dates and status only, never an amount, party or file name from their books.
-- last_active: last sign-in, session renewal (daily), action or item sent, whichever is later.
create or replace function ll_admin_user_logins(p_period text, p_firm uuid default null)
returns table (firm_id uuid, business text, firm_status text, created_at timestamptz, user_id text, user_name text, email text, banned boolean, approval text,
  last_active timestamptz, sent_total int, sent_month int, failed int, waiting int, review int, vouchers int, read_month int, ai_cost_micro_usd bigint, ai_cost_total_micro_usd bigint,
  kanakku_status text, kanakku_error boolean)
language sql stable security definer set search_path = public as $$
  with f as (select * from firms where kind = 'user' and (p_firm is null or id = p_firm)),
  c as (
    select c.firm_id, count(*)::int as n, count(*) filter (where to_char(c.created_at at time zone 'Asia/Kolkata', 'YYYY-MM') = p_period)::int as n_month,
      count(*) filter (where c.status = 'failed')::int as failed, count(*) filter (where c.status in ('received', 'queued', 'processing', 'awaiting_key'))::int as waiting, max(c.created_at) as last_at
    from captures c join f on f.id = c.firm_id group by c.firm_id),
  t as (select t.firm_id, count(*)::int as n from transactions t join f on f.id = t.firm_id where t.review_state = 'needs_review' and t.source <> 'statement' group by t.firm_id),
  v as (select v.firm_id, count(*)::int as n from de_vouchers v join f on f.id = v.firm_id where v.status = 'active' and v.deleted_at is null group by v.firm_id),
  u as (
    select u.firm_id, sum(u.ai_cost_micro_usd)::bigint as cost_all, coalesce(sum(u.ai_cost_micro_usd) filter (where u.period = p_period), 0)::bigint as cost,
      coalesce(sum(u.captures_processed) filter (where u.period = p_period), 0)::int as n
    from usage_counters u join f on f.id = u.firm_id group by u.firm_id)
  select f.id, f.name, f.status::text, f.created_at, o.id, o.name, o.email, coalesce(o.banned and (o.ban_expires is null or o.ban_expires > now()), false), o.approval_status,
    greatest(c.last_at, (select max(s.updated_at) from session s where s.user_id = o.id and s.impersonated_by is null),
      (select max(a.created_at) from audit_log a where a.firm_id = f.id and a.actor_user_id = o.id)),
    coalesce(c.n, 0), coalesce(c.n_month, 0), coalesce(c.failed, 0), coalesce(c.waiting, 0), coalesce(t.n, 0), coalesce(v.n, 0),
    coalesce(u.n, 0), coalesce(u.cost, 0), coalesce(u.cost_all, 0), k.status, coalesce(k.last_error is not null, false)
  from f
  left join lateral (
    select x.* from memberships m join "user" x on x.id = m.user_id where m.firm_id = f.id and m.status = 'active' and m.role = 'owner' order by m.created_at limit 1) o on true
  left join c on c.firm_id = f.id left join t on t.firm_id = f.id left join v on v.firm_id = f.id left join u on u.firm_id = f.id
  left join lateral (select k.status, k.last_error from kanakku_connections k where k.firm_id = f.id order by k.created_at limit 1) k on true
  order by f.created_at desc
$$;

-- Admin → User login charts: new accounts and items sent per day (India time), the last p_days days.
create or replace function ll_admin_user_logins_daily(p_days int)
returns table (day text, accounts int, sent int)
language sql stable security definer set search_path = public as $$
  with d as (select generate_series((now() at time zone 'Asia/Kolkata')::date - (p_days - 1), (now() at time zone 'Asia/Kolkata')::date, interval '1 day')::date as day),
  a as (select (created_at at time zone 'Asia/Kolkata')::date as day, count(*)::int as n from firms where kind = 'user' and created_at > now() - make_interval(days => p_days + 1) group by 1),
  s as (select (c.created_at at time zone 'Asia/Kolkata')::date as day, count(*)::int as n from firms f join captures c on c.firm_id = f.id
    where f.kind = 'user' and c.created_at > now() - make_interval(days => p_days + 1) group by 1)
  select to_char(d.day, 'YYYY-MM-DD'), coalesce(a.n, 0), coalesce(s.n, 0) from d left join a using (day) left join s using (day) order by d.day
$$;
-- Admin → AI cost: every organization's cost per month, and where the files came from. One row without a month when nothing was read.
create or replace function ll_admin_ai_cost()
returns table (firm_id uuid, name text, kind text, period text, files int, cost bigint, kanakku bigint, whatsapp bigint, app bigint)
language sql stable security definer set search_path = public as $$
  select f.id, f.name, f.kind::text, u.period::text, coalesce(u.captures_processed, 0), coalesce(u.ai_cost_micro_usd, 0),
    coalesce(u.cost_kanakku_micro_usd, 0), coalesce(u.cost_whatsapp_micro_usd, 0), coalesce(u.cost_app_micro_usd, 0)
  from firms f left join usage_counters u on u.firm_id = f.id order by f.name, u.period
$$;
grant execute on function ll_admin_ai_cost() to ll_app;
grant execute on function ll_admin_user_logins(text, uuid), ll_admin_user_logins_daily(int) to ll_app;

-- Platform-level audit entries (firm_id null) — tenant RLS cannot write these.
create or replace function ll_platform_audit(p_actor text, p_action text, p_entity text, p_entity_id text, p_meta jsonb)
returns void language sql volatile security definer set search_path = public as $$
  insert into audit_log (firm_id, actor_user_id, action, entity, entity_id, meta) values (null, p_actor, p_action, p_entity, p_entity_id, coalesce(p_meta, '{}'::jsonb))
$$;

create or replace function ll_admin_platform_audit(p_limit int)
returns table (id uuid, actor text, actor_email text, action text, entity text, entity_id text, meta jsonb, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select a.id, u.name, u.email, a.action, a.entity, a.entity_id, a.meta, a.created_at
  from audit_log a left join "user" u on u.id = a.actor_user_id
  where a.firm_id is null order by a.created_at desc limit p_limit
$$;

-- Permanently delete a firm and all its data (cascades). Storage objects are removed by the caller.
create or replace function ll_admin_delete_firm(p_firm uuid)
returns void language sql volatile security definer set search_path = public as $$
  delete from firms where id = p_firm
$$;

grant execute on function ll_admin_user_memberships(text), ll_admin_user_firm_summary(), ll_admin_platform_stats(text),
  ll_platform_audit(text, text, text, text, jsonb), ll_admin_platform_audit(int), ll_admin_delete_firm(uuid) to ll_app;

-- ---------------------------------------------------------------- Books & Tally (ADR 0006)
-- Public client report /c/[token]: there is no firm context before the token is resolved.
-- Returns only the ids; the page then reads everything inside withFirm(firm_id) under RLS.
create or replace function ll_share_link_lookup(p_token_hash text)
returns table (link_id uuid, firm_id uuid)
language sql stable security definer set search_path = public as $$
  select s.id, s.firm_id from share_links s where s.token_hash = p_token_hash
$$;
grant execute on function ll_share_link_lookup(text) to ll_app;

-- Platform ops (backups, restore tests, health checks) are written by the owner role only.
revoke all on ops_runs from ll_app;
-- Snapshots are append-only.
revoke update, delete on report_snapshots from ll_app;
grant update (pdf_key) on report_snapshots to ll_app;
