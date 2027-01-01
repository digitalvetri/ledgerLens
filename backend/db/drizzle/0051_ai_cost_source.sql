ALTER TABLE "usage_counters" ADD COLUMN "cost_kanakku_micro_usd" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_counters" ADD COLUMN "cost_whatsapp_micro_usd" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_counters" ADD COLUMN "cost_app_micro_usd" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Cost already spent, where the saved reads still say which file it was. What cannot be told stays out of the three.
WITH r AS (
  SELECT d.firm_id, to_char(d.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') AS period, d.cost_micro_usd AS cost,
    coalesce(
      (SELECT c.wa_message_id FROM captures c WHERE c.firm_id = d.firm_id AND c.client_id = d.client_id AND c.image_sha256 = d.sha256 ORDER BY c.created_at LIMIT 1),
      (SELECT coalesce(c.wa_message_id, 'UPLOAD-') FROM client_documents x LEFT JOIN client_documents p ON p.id = x.parent_id LEFT JOIN captures c ON c.id = coalesce(x.capture_id, p.capture_id)
        WHERE x.client_id = d.client_id AND x.sha256 = d.sha256 ORDER BY x.created_at LIMIT 1)) AS msg
  FROM document_reads d WHERE d.cost_micro_usd > 0
), s AS (
  SELECT firm_id, period,
    sum(cost) FILTER (WHERE msg LIKE 'KANAKKU-%') AS kanakku,
    sum(cost) FILTER (WHERE msg NOT LIKE 'KANAKKU-%' AND msg !~ '^(UPLOAD|MSG)-') AS whatsapp,
    sum(cost) FILTER (WHERE msg ~ '^(UPLOAD|MSG)-') AS app
  FROM r WHERE msg IS NOT NULL GROUP BY 1, 2
)
UPDATE usage_counters u SET cost_kanakku_micro_usd = coalesce(s.kanakku, 0), cost_whatsapp_micro_usd = coalesce(s.whatsapp, 0), cost_app_micro_usd = coalesce(s.app, 0)
FROM s WHERE s.firm_id = u.firm_id AND s.period = u.period AND coalesce(s.kanakku, 0) + coalesce(s.whatsapp, 0) + coalesce(s.app, 0) <= u.ai_cost_micro_usd;
