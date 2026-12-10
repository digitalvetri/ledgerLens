# WhatsApp → Ledger: how it works and its known limits

## How a message becomes a Ledger entry

1. **Received.** Every image, document and text sent in a linked client group is stored as a *capture*.
   A file that cannot be taken in (a type that cannot be read, such as Word; larger than the size limit; a file
   inside a ZIP beyond 300 files or 100 MB) is kept as a **failed** capture with the reason — never dropped unseen.
2. **Caption first.** The caption (or the typed message) is read before the file, by rules only (no AI):
   whose books (the client's name, also shortened or its short capital form), the person (role words such as
   "plumber" kept apart), what the money was for (ledger head), advance, balance / settlement, payment mode, amount,
   reference, project. Tamil transliteration ("Shanmugam ku advance kuduthom") is understood.
3. **The file is read** (AI, the firm's own key): date and time, amount, UTR, UPI transaction id, both sides' name,
   UPI id, masked account and bank, status, app, note. Missing values stay empty — never invented.
4. **Combined.** The caption decides the party, the purpose and the narration; the file gives the figures. Where they
   disagree (amount, person, company, purpose) the entry is **held for clarification** — neither side is picked.
5. **Matched.** A proof of a payment already in the Ledger (a typed message, a bill) becomes that entry's proof —
   one payment, one entry. A typed message and a proof are linked only when the person or a reference agrees
   (up to 7 days apart when the person agrees); amount and date alone are never enough — that pair is held.
6. **Duplicates.** Same file, same WhatsApp message, same UTR or same invoice → marked *duplicate* of the original
   (kept, never overwritten; no second voucher). A look-alike image with the same amount and minute → Review, not a
   confirmed duplicate. Two payments of the same amount with different references stay two.
7. **Ledger and Books.** The entry is dated by the proof's own date (not the upload date). Approved entries post to
   Books automatically; a posting that fails is kept as *failed* with its reason and posted on the next sync, once.

## Switches

| Setting | Default | What it does |
|---|---|---|
| `STUCK_CAPTURE_RETRY=on` (worker env) | **off** | Every 10 minutes, captures from the last 3 days whose job was lost (status received / queued / processing for 15+ minutes, under 5 attempts) are queued again. Re-reading a file uses the firm's AI key, so it stays off until approved. |

## Known limitations

1. **Messages sent from the WhatsApp number connected to LedgerLens are ignored.** Only other members' messages are
   read. This keeps the app from reading its own replies. To test, send from another member's phone.
2. **A screenshot showing several payments is not split.** It is held for Review (`MULTI_TXN`); a person enters the
   payments. Splitting would need a change to the AI read and a paid validation run.
3. **A staff / salary advance with no person named posts to the holding (Suspense) account**, to be explained in
   Review. Posting it to a "Staff Advance" ledger needs a change to the shared Books posting rules, which the
   protected Book Converter also uses.
4. **A purpose word the app does not know becomes an expense ledger of that name** ("paid 3000 for wiring" →
   "Wiring", under Indirect Expenses). This is the existing Books rule (shared with the Book Converter).
   Settlement words (balance, final, settlement, dues…) are not treated as a purpose.
5. **The advance-settlement rule applies to new entries only.** A payment already posted to Books is never re-posted
   because an advance to the same person arrived later.
6. **Captions are read by rules, not AI.** Very unusual phrasings may leave the person or purpose unread; the entry
   then follows the safe default (held, or an expense — never a ledger named after the recipient).
7. **No validation run with the real AI has been done for these changes** (all tests use mock readers).
