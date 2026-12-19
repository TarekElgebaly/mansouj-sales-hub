# AI CFO agent: what the owner has discussed with it (digest)

Sources, all read with SELECT only on 2026-12-19: `cfo_conversations`, `cfo_messages`, `cfo_knowledge`, `cfo_knowledge_history`, `cfo_actions`, `cfo_tasks`, `cfo_task_events`, `cfo_watch_rules`, `cfo_reports`. Supporting tables were `fin_supplier_payments`, `fin_suppliers`, `fin_supplier_balances`, `fin_accounts`, `fin_cash_ledger` and `fin_supplier_size_rules`.

The raw chronological transcript is kept outside the repo, at `/tmp/claude-0/s/519348211401/scratchpad/cfo_chat_raw.md`. Amounts are in EGP. Dates are UTC unless marked Cairo.

## 1. Volume and period

| Item | Count |
|---|---|
| Conversations | 28 |
| Messages | 144 (59 from the owner) |
| Knowledge rules | 20 (17 active, 3 retired), plus 11 history rows |
| `cfo_actions` | 34: 26 executed, 3 rejected, 3 reversed, 2 left at "proposed" |
| `cfo_tasks` | 63 (5 still open). All are monitor alerts; none were created in chat. |
| `cfo_watch_rules` | 0 |
| `cfo_reports` | 0 |

- **Period:** the first message is 2026-12-06 21:00 and the last is 2026-12-17 15:37.
- **Model:** `google/gemini-3.8-flash`, called through the Lovable AI Gateway.
- **Who is the owner:** Tarek. Ledger notes say "بطلب طارق". Payroll lists "Tarek Elgebaly".
- **Language:** the owner writes short, informal Egyptian Arabic, often with typos ("عيىصل", "فيمة", "هارف"). He usually attaches a photo or PDF of an invoice.

## 2. What the owner uses the CFO for

The owner uses it as a chat-driven bookkeeper. In order of frequency:

1. **Recording cash expenses** in one line, deducted from `الكاش · Cash in hand`:
   - Claude AI subscription: 1,051 on 6 Dec and 1,380 on 10 Dec, category Software.
   - Meta ads: 20,000 on 8 Dec. Other ads: 13,000 on 13 Dec.
   - Reel shoots: 5,000 on 8 Dec, and 5,000 to influencer/creator "منى نصر" on 13 Dec, both under Advertising.
   - "خامات" (raw materials): 3,075 on 6 Dec.
   - Salary of "Rasha Operation Amazon": 16,188 on 8 Dec. This was recorded as a cash movement with category salary.
2. **Supplier invoices from photos, PDFs or XLSX files.** The owner sends a file plus terms in one sentence, for example "سجّلها آجل، اللحاف الكبير 3097، والبضاعة وصلت…". He expects the agent to:
   - book the invoice (cash, credit/آجل or cheque);
   - map the lines to Shopify SKUs and website sizes;
   - receive the goods;
   - push **quantities only** to Shopify.
3. **Supplier cheques:** registering them, correcting their amounts, and having them deducted from cash once they clear.
4. **Kashier payouts:** when the next one arrives, and making sure they are in cash.
5. **Liquidity questions:** "cash can't cover 7 days of obligations" (opened from an alert), and "مش هارف اشوف الكاش".
6. **Order lookups:** the last delivered order, and the status of #6412.

## 3. Cash accounts and banks

- In the DB there is one account: **`الكاش · Cash in hand`** (kind cash). Its opening balance is 320,197 on 2026-12-05, and it receives collections from 2026-12-06.
- The owner's cheques are drawn on **CIB**. No CIB bank account exists in `fin_accounts`, so the agent itself said "الحساب البنكي الوحيد المسجل … هو الكاش".
- The owner told it to treat cheques "drawn on CIB" as deducted from the cash account ("اتصرف واتخصم من الكاش"). This bank-vs-cash ambiguity runs through every cheque conversation.
- On 19 Dec the ledger balance is about 144,181. It was about 210–270k during the chat period, and it dropped after the 125k Badrawy cheque on 15 Dec.
- Fixed items recorded on 5 Dec (opening day):
  - payroll: Hager 11k, Aisha 4k, Sayed 10k, Tarek 20k + 30k, Yara 10k, Arwa 20k;
  - rent 27k;
  - Shopify subscription 17.6k.
- Recurring and ad-hoc costs seen later:
  - Higgsfield AI 8,500;
  - photo session 20,000 (14 Dec);
  - Snapchat ads (50 USD × 54.20);
  - packaging bags from "شنط - شريف (مصنع الهنا)" 6,000;
  - transport for Badrawy and Cloudy goods, 1,000 each.

  These were entered outside the CFO chat.

## 4. Suppliers

### Cloudy / كلاودي — duvets

**Cheques the owner registered on 7 Dec** (bank CIB; the agent made up the numbers because the owner had none):

| Cheque | Amount | Due |
|---|---|---|
| CHQ-CLOUDY-1012 | 165,000 | 2026-12-10 |
| CHQ-CLOUDY-2012 | 45,000 | 2026-12-20 |

The agent had first insisted on a cheque number. The owner answered "بنك cib وسميهم عندك زي ما انت عاوز".

**Correcting the 10 Dec cheque (10 Dec).** The owner first said its value was 168,112, then corrected himself to **68,216** ("فيه غلط عندي"). The agent did each correction as a reversal plus a new cheque:

- `-R` for 168,112, later cancelled;
- `-V2` for 68,216, which is the live one.

Before that, the owner rejected a proposal to "clear 165k + pay a 3,112 difference" and asked "عدل قيمة الشيك فقط".

**Clearing the 68,216 cheque.** The owner said it had cleared and he had already marked it cleared in the UI, yet cash had not moved. The agent's `propose_cheque_status` failed. It then posted a plain cash movement of −68,216. In `fin_supplier_payments` the -V2 row is now "paid 2026-12-10".

**Invoice saga (8–9 Dec).** One photo (`IMG_1862.jpeg`) contained 3 invoices. The owner re-sent it about 7 times. See §7 for the problems this caused. What the owner finally decided (9 Dec):

- Merge everything into **one invoice "500+502", 55 pieces, 168,920**, paid by **one cheque due 2027-01-10**.
- The large microfiber duvet costs **3,097** (the printed price was 3,000).
- Sizes map to website sizes:

  | Supplier size | SKU |
  |---|---|
  | 260×240 and 270×250 | Duvet-240 |
  | 250×230 | Duvet-220 |
  | 250×190 | Duvet-180 |

- The **natural feather duvet (Duvet-F240), 5 × 5,796**, is owed to the supplier but **not added to stock** ("الريش متعدّ في المخزون قبل كده").

These mappings are now stored as owner-approved `fin_supplier_size_rules` (10 rows, "owner approved 2026-12-09"). There is one approved price: Duvet-240 = 3,097.

**Balance:** `fin_supplier_balances` shows invoices 168,920, paid 68,216, cheques scheduled 213,920, and opening balance **not recorded**.

### El Badrawy / البدراوي — sheets, duvet covers, pillow sets (main supplier)

- **Opening balance:** recorded as 519,574 on 2026-11-24. The supplier note says "Opening 521,054 (24/11): Oct statement…".
- **Cheque list:** a long list was imported on 5 Dec from the owner's cheque list, without numbers or banks:

  | Due | Cheques |
  |---|---|
  | 15 Dec | 125k |
  | 30 Dec | 2 × 125k |
  | 15 Jan | 2 × 125k |
  | 30 Jan | 2 × 125k |
  | 15 Feb | 250k |
  | 28 Feb | 250k |
  | 15 Mar | 250k |
  | 30 Mar | 250k |
  | 15 Apr | 125k + 250k |
  | 30 Apr | 125k (added 19 Dec "on Tarek's word (main chat)") |

  Total scheduled is 2,250,000.
- **Big invoice, 12 Dec:** BADRAWY-2026-12-12 from XLSX, **63 lines, 493 pieces, 746,676**, on credit (covered by the scheduled cheques). The owner gave an exact instruction: receive it on 12/12, **push_to_shopify = false** because the quantities were already added, "ماتغيرش التكاليف وماتحفظش أسعار", and show a preview before executing. All SKUs matched.

  Price flags: SAT600 sheets are 32–37% cheaper than the last purchase:

  | SKU | New price | Previous |
  |---|---|---|
  | WH200 | 2,240 | 3,320 |
  | WH180 | 2,100 | 3,230 |
  | WH160 | 1,965 | 3,100 |

  The SKU families in the file are JER-*, Jer- PILLOW-*, FSWK/FSGQ/FSGS600, PER-DU600, SAT600, SAT-DU600/1000, JAC-FL1000 and PCP.
- **The 15 Dec 125,000 cheque:** see §8.

### Hegazy / حجازي

- **10 Dec:** a PDF invoice `hegazy-invoice-20260224` (dated 2026-02-24) on credit, plus a Shopify quantity update:
  - كوفرتة طاجي TA66: 4 × 1,300;
  - TA62: 2 × 1,300;
  - كوفرتة سينجل SN67: 2 × 850.

  That is 9,500. The agent excluded a 250 shipping line. The owner asked "خصمت الشحن من الكاش؟" and then "ال٢٥٠ وضعها ايه". He decided the 250 is added to Hegazy's credit, so a separate shipping-only invoice of 250 was created and the total is 9,750. He then worried about duplication ("علشان متتكررش").
- **13 Dec:** cash payment of 20,000 to Hegazy. His opening balance is not entered, so the balance shows **−10,250**. The agent flagged this.
- The monitor raised a "292 days overdue" alert because of the February invoice date.

### Qotun / قطن (qotun.net — online purchases of sateen sheets and mattress protectors)

- **6 Dec:** invoice 6,420 paid cash, for SAT600-WH160 and SAT600-WH200, +1 each.
  - The agent first said the supplier was not recognized, then called it "El Badrawy" in its reply.
  - The owner said: "هتضيف اعداد فقط على شوبيفاي ومش هتحدث اي اسعار".
- A 3,230 payment for a king sheet (SAT600-WH180) was added outside chat.
- **9 Dec:** 4 mattress protectors, M-Protector 200, at 1,300 each = 5,200.
  - The owner first wanted the cost booked as an **expense** ("تكلفة الفاتورة سجلها مصاريف"). The agent refused, citing the rule that purchases are inventory.
  - The owner then said "from البدراوي, paid cash". The agent booked it as a Badrawy cash invoice and used a **stock count** (set to 7) instead of a receipt.
  - It now sits under Qotun, so it was re-assigned outside chat.
- An open task says one Qotun piece "لسه ما وصلتش".

## 5. Kashier and Bosta

### Kashier

- **7 Dec:** the owner asked why that day's Kashier transfer was not in cash. The agent explained that payouts after 5 Dec need a confirmed deposit, and recorded 13,058.93 manually.
- The owner then said "عاوزك تسجلة من نفسك بعد كدا". The agent proposed, and the owner approved, a **business-rule change**: Kashier settlements are auto-recorded into cash on the payout date at the expected net. This is now the active Kashier knowledge row.
- **10 Dec:** the owner said "الغي اخر خطوات من كاشير، الكاش كان تقريبا 215000". The agent found duplicate Kashier rows:
  - 9 Dec: 3 entries;
  - 7 Dec: the auto entry plus the manual 13,058.93.

  It posted a −43,948.89 correction. About 18 minutes later that correction was **reversed** by an "owner-approved restore of cash to its 10 Dec 19:20 Cairo state", which excluded the four Kashier entries made 20:08–20:15 Cairo.
- Commit `493259a "Prevent duplicate Kashier cash transfers and repeated saves"` followed.
- Kashier differences on 7, 9 and 15 Dec are now small "تسوية فرق" ledger lines marked "اتجاهل بطلب طارق 17 Dec".
- **Fee rule:** 2.2% plus 14% VAT on the fee. The transfer fee was 5 EGP; on 10 Dec the owner changed it to **10 EGP per daily transfer**. Payout is 2 business days after the order, skipping Friday, Saturday and holidays.

### Bosta

Bosta was not discussed directly in chat. The rules came from owner decisions made in the main engineering chat and are stored as knowledge. The ledger now carries:

- Bosta transfers (MONCOD14DEC26, TUECOD15DEC26);
- fee offsets;
- shipping cost adjustments.

The agent did use `bosta_collections` when answering "آخر أوردر اتسلم" on 13 Dec.

## 6. Owner rules and decisions, by date

These come from chat and from knowledge rows. Rows marked "owner decisions up to 2026-12-06" were seeded on 8 Dec.

- **Up to 6 Dec (knowledge seed):**
  - **Cash** = opening + automatic COD collections after the opening date + recorded movements.
  - **Suppliers:** invoice, receipt and payment are separate events. Purchases are inventory, never an expense. A cheque settles the supplier when issued but reduces cash only when cleared. An opening balance that was not entered is unknown, not zero.
  - **Payroll order:** Tarek, Arwa, Karim, Yara, Sayed, Hager, Aisha, Rent. Karim = 3.5% of the previous month's delivered sales, locked on day 10 (Cairo).
  - **Accounting:**
    - net sales = gross − refunds − store credit;
    - COGS = the historical cost per line, never overwritten;
    - inventory is valued at replacement cost.
  - **Inventory:** Shopify changes only after approved quantities and a confirmed physical receipt. Each line is pushed once. Selling prices are never changed.
  - **Collections:**
    - There is no "other" payment method: anything that is not Kashier is cash.
    - An archived order = delivered and paid.
    - A COD collection is net of the recorded shipping cost (first payment only).
    - Expected courier collections = shipped COD orders that are not archived.
  - **Historical:** a one-time reconciliation on 5 Dec.
- **6 Dec (chat):** when updating Shopify, add quantities only and never update prices.
- **7 Dec (chat):** auto-record Kashier payouts. Cheque numbers may be placeholders; the bank is CIB.
- **8 Dec:**
  - Default shipping is 200. A verified Bosta cost replaces it only on delivery or refusal.
  - The Cancelled Orders Shipping Loss is recognised once per order.
  - After archive, a collection never changes; cost differences are posted as dated adjustments.
- **8–9 Dec (chat, Cloudy):**
  - one merged invoice;
  - large microfiber duvet = 3,097;
  - size mapping to website sizes;
  - feather duvets are payable but kept out of stock;
  - cheque due 10 Jan.
- **9 Dec:** for Kashier (prepaid) orders, shipping leaves cash once on the delivery date, from 6 Dec onward.
- **10 Dec:**
  - Kashier transfer fee is 10 EGP.
  - Final Bosta rules (COD = Bosta receivable; cash moves only on a confirmed actual transfer). An earlier Bosta rule from the same day was retired.
  - Bosta pickup fees are conditional, recorded only when actually charged.
  - Bosta opening baseline: everything before it is closed.
  - Hegazy shipping is added to his credit.
- **12 Dec (chat):** Badrawy invoice with no Shopify push, no cost changes, no saved prices, preview first.

## 7. Problems and complaints the owner raised

1. **Cheques do not reduce cash.** This came up on 10 Dec and 15/17 Dec:
   - "الشيك اتصرف انهردا ف ليه الفلوس متخصمتش من الكاش";
   - "شيك 15 ديسمبر من البدراوي متخصمش ليه".

   By design, cash moves only when a cheque is marked Cleared with an account. On 10 Dec the owner had marked it cleared in the UI and cash still did not move. The agent's `propose_cheque_status` failed, and it worked around this with a manual cash movement.
2. **Expenses not deducted.** On 6 Dec a 3,075 raw-materials expense had been saved with no paying account.
3. **Kashier transfer missing from cash, then duplicated.** The auto-record rule plus manual entries tripled 9 Dec. A correction was posted, then reversed by a restore.
4. **Files not read, or read wrongly:**
   - An expense screenshot became a stray supplier-invoice draft (6 Dec).
   - `IMG_2234.png`: "No invoice found" (13 Dec).
   - The Cloudy photo was read differently each time: supplier sometimes unrecognised; invoice numbers and totals paired differently.
   - About 20 stray drafts were created.
   - An HTTP 524 gateway timeout occurred.
5. **Irrelevant answers.** Four times on 8 Dec the chat answered with canned figures (inventory replacement value 2,235,627, December P&L, duvet margin) instead of handling the invoice. The owner asked "انت بتتكلم عن ايه؟".

   Cause: on any AI failure the UI fell back to the rules engine (`src/lib/ask-cfo.ts`). `src/components/finance/ask-cfo-tab.tsx` now limits that fallback to 402/503/429 errors.
6. **Step limit.** "ما لحقتش أخلص كل الخطوات" appeared twice. This message comes from `MAX_TOOL_ROUNDS` in `src/routes/api/cfo/agent.ts`.
7. **Partial execution.** The merged Cloudy invoice posted, but the receipt failed with `null value in column "shopify_status" of relation "fin_inventory_receipt_lines"`. A second receipt action had to be approved.
8. **Duplicates.** The owner worried that the Hegazy shipping line would duplicate. Duplicate drafts appeared on every re-upload. Duplicate cash rows appeared from Kashier.
9. **Wrong supplier attribution.** Qotun purchases were called "El Badrawy", and the 5,200 protector invoice was later moved to Qotun.
10. **Unanswered message.** 15 Dec 12:09, "شيك 15 ديسمبر بتاع البدراوي اتدفع، ف هل اتخصم من الكاش ولا لا", has no reply.

## 8. Open and unresolved items

### Badrawy 15 Dec cheque, 125,000, CIB

On 9 Dec the agent itself listed it as due on 15 Dec. On 17 Dec it said that no Badrawy cheque was due on 15 Dec and that the nearest was 30 Dec.

It then created a **new** cheque payment, CHQ-15DEC-CIB, instead of clearing the existing scheduled one. That payment had status "scheduled", so it probably did not move cash, even though the chat said "اتنفذت" (balance 271,825).

The data has since been fixed outside chat: CHQ-15DEC-CIB is cancelled, the original list cheque is marked paid on 15 Dec, and the ledger shows −125,000 on 15 Dec. **The owner was never told this in the CFO chat.**

### Other open items

- **Cheque modelling:**
  - There is no CIB bank account, so cheques "on CIB" are deducted from Cash in hand.
  - The Badrawy cheques have no numbers or banks.
  - The Cloudy cheque due 2027-01-10 has no number.
- **Opening balances not recorded:** Cloudy, Hegazy (shows −10,250) and Qotun.
- **Cloudy CHQ-CLOUDY-2012, 45,000, due 2026-12-20:** an open task.
- **Open monitor tasks on 19 Dec:**
  - a Qotun piece not delivered;
  - an unusual Advertising expense of 20,000 (photo session, 14 Dec);
  - 35 out-of-stock SKUs that are selling;
  - late courier collections of 9,675 (2 orders);
  - the Cloudy cheque above.
- **Two stale `post_purchase_draft` actions** were left in "proposed" status (8 Dec).
- **Liquidity is tight:**
  - salaries are about 190k a month;
  - supplier debt is about 2.5M, with about 643k due within 30 days (13 Dec figure);
  - cash is about 144k on 19 Dec;
  - Badrawy cheques of 250k are due on 30 Dec.

## 9. Agent mechanics an engineer should know

- **Read tools:**
  - cash: `cash_position`, `cash_ledger`, `cash_flow_monthly`, `kashier_payouts`, `receivables`;
  - suppliers and purchases: `supplier_obligations`, `supplier_invoices`, `suppliers`, `purchase_draft`, `supplier_knowledge`, `purchase_cost_history`;
  - orders: `bosta_collections`, `order_lookup`, `order_financial_history`, `order_operations`;
  - products: `product_performance`;
  - general: `expenses`, `alerts`, `audit_findings`, `daily_briefing`, `list_tasks`, `recent_actions`, `business_rules`.
- **Write proposals** (each shows an approve card in chat, then a `✅ اتنفذت` or `❌ اترفضت` message):
  - cash: `propose_cash_movement`, `propose_record_expense`;
  - suppliers: `propose_supplier_payment`, `propose_supplier_invoice`, `propose_post_purchase_draft`, `propose_cheque_status`;
  - stock: `propose_inventory_receipt`, `propose_stock_count`;
  - other: `propose_business_rule`, `propose_reversal`.
- **Invoice uploads:** each upload creates DRAFT purchases immediately, through `/api/cfo/invoice-extract`. Re-sending the same file therefore multiplies drafts. Only invoice numbers that are already known are caught as DUPLICATE.
- **Alert "help me with" prompts:** these start chats prefilled with "ساعدني في: …".
- **Code:** `src/lib/cfo-*.ts`, `src/routes/api/cfo/agent.ts` and `src/routes/_authenticated/ai-cfo.tsx`. `AGENTS.md` holds the binding rules for cash, cheques, Bosta and Kashier.
