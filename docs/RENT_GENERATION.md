# Generate rent

How rent invoices are raised, and every rule behind the amounts. The rules
here were agreed before the feature was built; the worked examples are the
same ones the tests check (`test/billing-test.mjs`, `test/rent-test.mjs`,
`test/split-test.mjs`).

## In one paragraph

Every lease has a **rent day**. Rent is billed **for the time already lived**:
with rent day 10, the invoice for **11 Sep – 10 Oct is due on 10 Oct**. On
Billing → **Generate rent** you pick the leases, add electricity and other
charges, check the totals, and issue the invoices (or save them as drafts).
Nothing is ever billed twice, nothing is billed without being shown first, and
nothing — rent or late fee — is added automatically.

## The rent day

- 1st to 28th, or **Last day of month** (31 stands for the last day, so
  February works). Required on every lease.
- A lease saved before rent days were required keeps working, but shows as
  *Rent day missing* on Generate rent until one is set (there is a *Save rent
  day* button right there).

## Periods and amounts

A **cycle** runs from the day after one rent day to the next rent day.

| Case | Example (rent ₹30,000, rent day 10) | Amount |
|---|---|---|
| Whole cycle | 11 Sep – 10 Oct, due 10 Oct | ₹30,000 — one month's rent, whatever the month's length |
| First part month (move-in) | moved in 20 Aug → 20 Aug – 10 Sep, due 10 Sep | 20–31 Aug: 12/31 × 30,000 = 11,612.90<br>1–10 Sep: 10/30 × 30,000 = 10,000.00<br>**₹21,612.90** |
| Last part month (move-out) | ended 20 Sep → 11–20 Sep, due 20 Sep | 10/30 × 30,000 = **₹10,000** |
| Rent day = last day | 1 – 28 Feb, due 28 Feb | ₹30,000 |

- A part month is charged **day by day, each calendar month at its own
  length** (August ÷ 31, September ÷ 30), one line per month on the invoice.
- **Yearly increase:** the lease's escalation % is only suggested. Each
  anniversary of the lease start waits for the owner to **approve** it (the
  new rent is prefilled from the %, and can be changed) or **skip** it this
  year (the rent stays; next year is suggested on the unraised rent). Each
  cycle is charged the rent in force on its first day. With 5% a year from
  11 Sep 2025, approved at ₹31,500, the cycle starting 11 Sep 2026 is
  ₹31,500; not yet decided, it is ₹30,000 and Generate rent marks it
  *Increase not decided*. Approving later raises only periods not billed yet —
  invoices already raised never change. A lease that does not start the day
  after its rent day gets the increase from the first cycle starting on or
  after the anniversary; the few days before that are charged the old rent.
- **Quarterly / half-yearly / yearly:** one invoice bundles 3, 6 or 12
  cycles, due on the last one's rent day. Quarterly from 20 Jul, rent day 10:
  20 Jul – 10 Oct (part month + two whole months), due 10 Oct; then
  11 Oct – 10 Jan, due 10 Jan.
- The lease's rent is always the **monthly** figure.

### The first part month: you are asked

When a monthly lease starts part-way through a cycle, Generate rent asks every
time:

- **Bill it now on its own** — e.g. 8–10 Sep, ₹3,000, due 10 Sep; or
- **Add it to the next invoice** — 8 Sep – 10 Oct, ₹33,000, due 10 Oct
  (raisable from 1 Oct).

Nothing can be generated for that lease until one is chosen.

## When an invoice can be raised

From the **1st of the month it is due in**. Run on 25 Sep:

| Due | Shown as | Ticked? |
|---|---|---|
| Before September | **Backlog** — never billed | No — tick to include |
| In September | **Ready** | Yes |
| October or later | *Not due yet*, with the date it can be raised | — |

Suggested routine: run Generate rent on the 1st of each month.

## Never billed twice, never skipped

- A period is *billed* once any rent invoice covers it — **draft, issued or
  void**. Voiding an invoice does not put its period back up for billing.
- Only the days between billed periods are offered, so a missed month in the
  middle is offered as backlog rather than skipped.
- If billing stopped on another day (invoices typed by hand), it carries on
  from there with a part cycle up to the next rent day.
- **Billed outside the app:** backlog months settled before the app was used
  can be marked *billed outside the app* with a reason. They are never offered
  again, never counted as income, and the mark can be undone.
- A rent invoice with **no period dates** cannot be matched to a period, so it
  is listed on its lease in step 1 to check by eye.
- Every rent figure is worked out again on the server when you confirm. If a
  lease was edited or billed by someone else in the meantime, that invoice is
  **skipped and named** on the result screen; the rest are created.

## An ordinary month: one screen

When every lease simply has this month's rent ready and there is nothing to
decide, Generate rent opens on one screen: the invoices, a column for
electricity units, *Add a charge to every invoice*, and **Issue** (asked once,
with the total) or **Save as drafts**. Each invoice has a tick: untick one to
leave that lease out of this run and bill it later. *All options* leads to the
three steps below at any time.

It opens on the three steps instead whenever something needs a decision: a
month never billed, a first part month, a late fee to decide, split shares, a
final bill, a rent invoice with no period, or a lease that cannot be billed
yet. The amounts and rules are the same either way — the server works every
figure out again when the invoices are raised.

## The three steps

1. **Select leases** — every lease with its status: *Ready*, *Backlog*,
   *Already billed*, *Not due yet*, *Rent day missing*, or *Needs end date*
   (terminated, but the end date is not the day the tenant left). Ended leases
   with rent still to bill get a *Final bill*.
2. **Edit invoices**
   - **EB quick grid** — electricity units per invoice; the rate is filled in
     from that lease's last electricity bill. Printed as
     *Electricity · 142 units @ ₹8*.
   - **Add a charge to every invoice** — e.g. Maintenance ₹500; each invoice
     can still remove it.
   - **Other charges** per invoice (water, gas, parking…), each with its own
     GST rate (0% unless you set one).
   - **Rent is locked.** *Adjust rent* asks for the new amount and a reason.
     The worked-out rent stays on the invoice and the difference is its own
     line, *Rent adjustment*. The reason is kept with the invoice and in the
     activity log; it is not printed.
   - **Late fees** (below), unticked.
   - Notes, printed on the invoice.
3. **Review** — totals by property, warnings (already past due, no electricity
   where there was some last time, rent adjusted, late fees charged), and a
   preview of any invoice. Then **Issue** or **Save as drafts**.

The result screen lists every invoice with WhatsApp and Print. What you type is
kept on the device as you go, so a closed tab offers *Continue where you left
off*.

**Drafts** are not sent, not owed, never overdue and never charged a late
fee. Issue them from Billing → **Drafts** (one at a time, or *Issue all*). A
draft is dated the day it is issued.

Invoices are numbered in one sequence, ordered by property, then unit. GST on
rent follows the lease; the CGST/SGST or IGST split is worked out as for any
invoice.

## Late fees — never automatic

- The daily job **no longer adds late fees**.
- An invoice becomes eligible once it is past its **grace days**, counted from
  its due date — or from the day it was issued, if that is later (an invoice
  raised after its due date could not have been paid on time).
- In step 2, the tenant's eligible overdue invoices are listed on their
  invoice, **unticked**: *Late fee ₹500 · INV-00123 was due 10 Sep*. Tick to
  charge it on the new invoice (as its own line, taxed like the rent).
- Left unticked, it is **offered again** next time. **Waive…** (with a reason)
  removes it for good; this is logged.
- An overdue invoice's own page shows the same choice — **Add late fee** (on
  that invoice) or **Waive** — for a tenant with no new invoice to carry it.
- Each overdue invoice is charged at most once. Deposits are never charged.

## Split bills

A lease can **split its bills between the tenants on it**: the primary tenant
and each co-tenant pay their own share, each on **their own invoice**.
Occupants never pay. Agreed with the owner on 28 Sep 2026.

- **Switch it on in the lease form** (*Split bills between tenants*) and give
  each person a share %, e.g. Anita 60 / Ravi 40. The shares must add up to
  100. They start from the first rent period not billed yet (the date can be
  changed); earlier periods stay with the primary tenant. Leases with the
  switch off are billed exactly as before.
- **One invoice per person.** Each rent period becomes one invoice per payer,
  billed to them: their receipts, WhatsApp messages, statements, arrears and
  late fees are their own. Paying one never touches the other: money paid over
  what an invoice owes only settles *that person's* other invoices.
- **What is shared.** Rent, electricity and any charge added to all are shared
  by %. In step 2 any other charge can instead go to **one person only**, and
  each person's rent can be **adjusted**, with a logged reason.
- **Rounding.** Each line is shared to the paisa; any paisa left over goes to
  the largest share (the primary tenant on a tie). ₹10,001 at 50/50 is
  ₹5,000.50 each; ₹10,000 at 33.33 / 33.33 / 33.34 is ₹3,333 / ₹3,333 / ₹3,334.
- **Late fees** are offered only to the person whose invoice is overdue, at
  their share of the lease's late fee (₹200 fee, 40% share → ₹80).
- **The deposit** stays one invoice, billed to the primary tenant. Settling it
  at move-out clears any unpaid invoice on the lease, co-tenants' included.

### Shares are dated, and never re-spread on their own

Every change of shares is a new split **from a date** (*Update shares* on the
lease page). A period is billed with the split in force on its **first day**,
so a month already billed keeps the shares it was billed with — new shares
cannot start on or before a month billed with shares.

When a payer **moves out**, the app asks at once for the new shares — the rest
are filled in with their old %, so the total shows what is missing — starting
the day after the move-out. Nothing is decided for you: until the new shares
are saved, **periods starting after the move-out are held**, and the lease
says so on its page, on the dashboard and in Generate rent. A new co-tenant
pays nothing until they are added to a split.

Example — 60 / 20 / 20 from 1 Jan, Kiran moves out 30 Sep:

| Period | Shares | Invoices |
|---|---|---|
| 11 Sep – 10 Oct | 60 / 20 / 20 (it starts before the move-out) | 3 |
| 11 Oct – 10 Nov | held until new shares are saved; then e.g. 75 / 25 from 1 Oct | 2 |

### Worked example

Rent ₹12,000 split Anita 60 / Ravi 40; EB 120 units × ₹8; a ₹500 key
replacement for Ravi only; Anita's earlier invoice is overdue and the lease's
late fee is ₹200.

| | Anita (60%) | Ravi (40%) |
|---|---|---|
| Rent (share of ₹12,000) | 7,200 | 4,800 |
| EB (share of ₹960) | 576 | 384 |
| Key replacement | — | 500 |
| Late fee (60% of ₹200) | 120 | — |
| **Total** | **7,896** | **5,684** |

## Who can

Managers and administrators generate rent, set and update shares, adjust it, charge or waive late
fees and mark periods as billed outside the app. Viewers see the invoices only.

## Where it lives in the code

| | |
|---|---|
| Periods and amounts (no database) | `supabase/functions/api/rent.js` |
| Candidates, generation, late fees, drafts | `supabase/functions/api/backend.js` — *generate rent* section |
| Database changes | `supabase/migrations/20260927000000_rent_generation.sql`, `20260928000000_split_billing.sql` |
| The screen | `assets/js/views/rentrun.js` |
| Split bills: shares (no database) | `supabase/functions/api/rent.js` — *split bills* section |
| Split bills: saving shares, holds | `supabase/functions/api/backend.js` — *split bills* section |
| Split bills: form, Update shares, lease panel | `assets/js/components/split.js` |
