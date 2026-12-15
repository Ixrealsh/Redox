# REDOX Pre-order — the plan

**One line:** a second way to buy on the same site. Customers reserve new pieces before they are made, pay small now and the rest when it lands, and watch it get made. Same look as the store. Different process.

**Where it lives:** `redoxdesignx.com/preorder`, inside this app, with the same nav, theme, payments, SMS and delivery. Not a second website. It gets its own flow and its own "ticket" look so it feels like its own place.

**Status (Dec 2026):** a coming-soon page is live at `/preorder`. It shows the six features as previews, and "Get first access" opens WhatsApp. Nothing on it takes money or stores data yet.

---

## 1. Why pre-order, and why most pre-order shops fail

**What the owner gets**

| Win | How |
| --- | --- |
| Expand with no dead stock | Make only what people already reserved. |
| Customers fund production | Deposits come in before the supplier is paid. |
| Real demand data | Exact colours and sizes come in before money is spent. |
| Bulk prices | One batch of 100 costs less per piece than 10 small buys. |
| Hype | Every batch is a drop: countdown, progress, scarcity. |

**Why people don't trust pre-orders in Ghana** (the platform has to beat each of these)

1. **"I paid and never got it."** Pre-order has a scam reputation.
2. **Silence.** Weeks go by with no news, so customers keep messaging to ask where their order is.
3. **Paying in full for something they haven't seen.**
4. **Wrong size** on a piece they never tried.
5. **Owner chaos.** Tracking who paid what, deposits, balances and sizes in WhatsApp chats.

Each feature below answers one of these. **Trust is the product. The clothes come second.**

---

## 2. The six features

### 1. Batches with a goal: the price drops as people join
Every pre-order lives in a **batch**: a piece, a close date, a goal and a ship-by date. A live meter shows how many have reserved. Price tiers drop as the count rises (example: GH₵240 → 215 at 50 → 190 at 100). **Everyone pays the final, lowest price.**
- *Why it wins:* every customer has a reason to share the link, so customers do the marketing.
- *Rule:* **the price can only go down.** What you see when you reserve is the most you will pay.

### 2. Pay small now, the rest when it lands
Three choices at reserve: **30% deposit** (balance when it lands), **pay in 3 parts**, or **pay in full**. MoMo, card or bank through Paystack, as now.
- *Why it wins:* it removes "full payment for something I haven't seen".
- *Smart side effect:* with deposits, a price drop simply lowers the balance, so there is nothing to refund.

### 3. Squad link (group orders)
One person starts a squad and shares the link on WhatsApp. **Each person picks their own size and pays their own share.** The squad reaches the bulk price together. The leader sees who has paid.
- *Who it's for:* church, campus, office, weddings, funerals, sports teams, family events.
- *Why it wins:* it removes the worst job in group orders (collecting sizes and chasing money in a WhatsApp group). This is the feature competitors don't have, and it ties straight into custom print.

### 4. Live journey + SMS + photo proof
Six stages: **Reserved → Batch closed → Making → On the way → Landed → Delivered.** Each stage sends an SMS and shows a real photo or video from production.
- *Why it wins:* it ends the silence. The proof photos also double as TikTok content.

### 5. The money-back promise
Plain words on every batch:
- **Batch doesn't happen? Full refund.**
- **Late past the ship-by date? Wait or refund, your choice, one tap.**
- **Change your size until the batch closes.**
- *Why it wins:* it answers "I paid and never got it" before anyone asks.

### 6. Vote what drops next
Customers vote on the next colour or piece. **A vote gives first dibs:** voters get the link before everyone else when that batch opens.
- *Why it wins:* the owner sees demand before spending a cedi, and voters come back.

**Smaller things that matter:** "Need it by" date for events (shows which batch arrives in time), size guide on every batch, reservation page with its own link (`/preorder/r/PO-0417`), founder badge for Batch 01 buyers.

---

## 3. How it works

### Customer (single)
```
Batch page ──► pick colour + size ──► choose: 30% / 3 parts / full ──► Paystack (MoMo)
     │
     └─► SMS "You're in" + reservation page (live journey)
            │
   batch closes ──► final price set ──► balance recalculated (only ever down)
            │
   making ──► on the way ──► LANDED ──► SMS with pay-balance link
            │
   balance paid ──► delivery (Relay rider in Accra, or the usual delivery)
```

### Squad
```
Leader: "Start a squad" ──► name, deadline, (logo for custom print)
     └─► share link to WhatsApp
Members: open link ──► pick size ──► pay own share ──► leader dashboard ticks them off
Deadline ──► squad closes ──► one delivery to the leader, or each to their own address
```

**Pre-orders stay out of the normal bag.** Reserving is its own one-piece flow, so in-stock items and pre-orders never mix in one payment.

---

## 4. Rules the owner must decide (recommended defaults)

| Rule | Recommended | Why |
| --- | --- | --- |
| Deposit | **30%** (50% for custom print) | Low enough to say yes; custom print can't be resold. |
| Price tiers | 2–3 tiers, ~10% steps | Steps big enough to be worth sharing for. |
| Batch window | **7–10 days** | Long enough to share, short enough to feel urgent. |
| Ship-by date | Supplier ETA **+ 7 days buffer** | Always deliver early, never late. |
| Late refund trigger | 14 days past ship-by | Clear and fair. |
| Balance window | 7 days after "Landed", SMS reminders on day 2 and 5 | |
| Unpaid balance | Deposit becomes **store credit** (90 days), piece goes on sale | Keeps trust. Don't keep their money. |
| Goal missed | Auto refund, or roll into the next batch (customer chooses) | |
| Price-drop difference (full payers) | Refund to MoMo, or credit + small bonus | Confirm MoMo refunds with Paystack. |
| Custom print | No refund after the proof is approved | Clear rule shown before payment. |

**Cash discipline:** keep deposits in a separate account until delivery. If a batch fails, the refund money must be there.

---

## 5. The owner's side (admin)

A new **Pre-orders** tab in the existing admin:
1. **Create batch:** piece, photos, colours, sizes, goal, tiers, deposit %, open/close/ship-by dates, optional cap ("only 200 made").
2. **Live board:** reserved count, money in, deposits vs paid in full, balances due.
3. **Size sheet:** totals per colour × size, export to CSV for the supplier, so you order exactly what's sold.
4. **Move stage:** one tap plus a photo, which SMSes everyone in the batch.
5. **Balances:** who has paid and who hasn't, with a one-tap resend of the pay link.
6. **Refunds/credits:** per person or whole batch (goal missed).
7. **Squads:** list, progress, leader contacts.
8. **Votes:** results, and "turn winner into a batch".
9. **On/off switch** for the whole pre-order section (same pattern as the Relay switch).

---

## 6. Build (technical)

**Reuse what already works:** Paystack (`payment-service.ts`, webhook, reconcile cron), Hubtel SMS (`sms.ts`), phone checks (`phone.ts`), delivery + Relay (`checkout-delivery.ts`), track-order, wholesale rules (`wholesale.ts`), Cloudinary (proof photos), rate limits, admin auth.

**New tables (Neon)**
| Table | Key fields |
| --- | --- |
| `preorder_batches` | slug, title, status, product jsonb (colours, sizes, photos), goal_qty, cap_qty, tiers jsonb, deposit_pct, opens_at, closes_at, ship_by |
| `preorder_reservations` | ref (`PO-xxxx`), batch_id, squad_id, name, phone, items jsonb, price_at_reserve, final_unit_price, paid, balance_due, plan (deposit/parts/full), status, delivery jsonb |
| `preorder_payments` | reservation_id, kind (deposit/part/balance/refund/credit), amount, paystack_ref, status |
| `preorder_stages` | batch_id, stage, note, media[], sms_sent_at |
| `preorder_squads` | code, batch_id, leader name/phone, deadline, delivery_mode, artwork (custom print) |
| `preorder_votes` | poll, option, phone hash, created_at (one vote per phone) |

**Routes**
- Pages: `/preorder` (hub), `/preorder/[batch]`, `/preorder/r/[ref]` (my reservation), `/preorder/s/[code]` (squad join)
- API: `/api/preorder/reserve`, `/pay`, `/squad`, `/vote`; admin `/api/admin/preorder/*`
- Cron: close batches at `closes_at`, compute final tier, send balance reminders, flag late batches

**Status machine:** `draft → open → closed (goal met | missed) → making → shipping → landed → delivered` (+ `cancelled`). Only admin moves `making` onward; cron handles `open → closed`.

**Tests:** tier pricing (only goes down), balance maths for all three plans, close-batch outcomes, squad pricing, refund/credit amounts. Same `node --test` setup as now.

---

## 7. Phases

| Phase | What ships | Goal |
| --- | --- | --- |
| **0 · Now** | Coming-soon page, nav + home teaser, WhatsApp first-access list | Build the list and the hype |
| **1 · Trust core** (~2–3 wks) | Batches, reserve with deposit/full, journey + SMS, money-back promise, admin board + size sheet | First real batch, 100% delivered |
| **2 · Growth engine** | Price-drop tiers, squad links, pay in 3 | Customers bring customers |
| **3 · Moat** | Voting with first dibs, custom-print squads (logo upload + proof), "need it by" planner | Own the events and groups market |

Swap the WhatsApp button for a **phone-number list** as soon as Phase 1 starts, so launch day is one SMS blast instead of manual messages. A `waitlist` table already exists (email only); add a phone column.

---

## 8. Launch playbook: make Batch 01 a sure win

The first batch sets the reputation. It **must** succeed.

1. **Pick a safe piece.** Proven demand (a bestseller in a new colour or weight), simple sizing, shortest lead time you can get. December–February is harmattan and events season, so heavyweight crewnecks or squad/event shirts fit.
2. **Set a goal you will surely hit** (40–60). Hitting the goal on day 3 is better marketing than a big goal hit at the last minute.
3. **First access is real.** Message the WhatsApp list a few hours before the public link. They are your first meter-fillers.
4. **Post the meter daily.** "12 more and the price drops" is the whole campaign.
5. **Film everything.** Every stage photo is a TikTok post.
6. **Deliver early.** Promise 21 days, deliver in 17.
7. **Batch 01 buyers become founders.** Badge, plus first access to every batch after.

---

## 9. Numbers to watch

| Number | Target |
| --- | --- |
| First-access list → reservation | 20%+ |
| Batches that hit their goal | 100% for the first three |
| Delivered by ship-by date | 95%+ |
| Balances paid within 7 days | 90%+ |
| Reservations from shared / squad links | Growing each batch |
| Buyers who join the next batch | 30%+ |

---

## 10. Risks and answers

| Risk | Answer |
| --- | --- |
| Supplier is late | Buffer in ship-by, honest SMS, wait-or-refund choice |
| Unpaid balances | Deposit, reminders, credit policy, piece goes on sale |
| MoMo refunds are slow or awkward | Deposit model avoids most refunds; store credit fallback |
| Squad members don't pay | Everyone pays their own share up front; leader never fronts money |
| Too much work for the owner | Size sheet, one-tap stage SMS, batch board |
| SMS cost | ~6 SMS per reservation; budget it into the price |
| Overselling | Optional batch cap |
