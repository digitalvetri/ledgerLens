# Extraction eval (Gate 3.2)

`eval/golden/` holds the golden set (Appendix C): one `*.json` per screenshot plus the image. **Images are gitignored** —
they are real client data; store them in the private evaluation bucket and sync locally before a run.

```
{ "image": "gpay_0001.jpg", "expected": { "is_payment_screenshot": true, "amount_paise": 320000, "utr": "330198765432",
  "txn_status": "success", "provider": "phonepe", "payee_vpa": "kumaryarns@okicici" }, "tags": ["phonepe","light"], "message_ts": "2026-10-28T05:20:00Z" }
```

Gate run (needs ≥ 200 real, anonymized screenshots and an Anthropic key):

    EXTRACTOR=anthropic ANTHROPIC_API_KEY=… EVAL_MIN_IMAGES=200 pnpm eval

`eval/synthetic/` is a tiny generated set used only to test the harness itself (`EVAL_DIR=eval/synthetic pnpm eval`).
Its numbers are not evidence of model accuracy.
