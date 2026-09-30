/**
 * Split bills: rent shared between the primary tenant and co-tenants, one
 * invoice per person (docs/RENT_GENERATION.md, "Split bills") — on the real
 * backend and a real Postgres (see pg-harness.mjs).
 *
 * Dates are built relative to today, so the checks hold whichever day they run.
 */
import { bootedSandbox, closeAll } from './pg-harness.mjs';
import { groupSplits, splitFor, splitHold, splitAmount } from '../supabase/functions/api/rent.js';

let failures = 0, passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failures++; console.log('  ✗ ' + name + '\n      ' + e.message); }
};
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/**
 * A lease from the 11th three months ago, rent day 10, ₹12,000, late fee ₹200
 * after 5 days' grace: two whole months of backlog and this month's, with
 * Anita the primary tenant and Ravi and Kiran co-tenants. `shares` turns
 * split bills on from the lease start ({ anita: 60, ravi: 40 } …).
 */
async function flat({ shares, lease: over = {}, occupants } = {}) {
  const { box, admin } = await bootedSandbox();
  const today = box.today();
  const [Y, M] = today.split('-').map(Number);
  const on = (offset, d) => iso(new Date(Y, M - 1 + offset, d));
  const c = async (action, payload, token = admin) => box.handle(action, payload, token);
  const must = async (action, payload, token) => {
    const res = await c(action, payload, token);
    if (!res.ok) throw new Error(action + ' failed: ' + res.error);
    return res.data;
  };
  const prop = (await must('create', { table: 'Properties', data: { name: 'Sunrise' } })).row;
  const unit = (await must('create', { table: 'Units', data: { property_id: prop.id, unit_number: 'A-101' } })).row;
  const person = async (name, phone) => (await must('create', { table: 'Tenants', data: { full_name: name, phone } })).row;
  const people = {
    anita: await person('Anita Rao', '9880011111'),
    ravi: await person('Ravi Kumar', '9880022222'),
    kiran: await person('Kiran Das', '9880033333'),
    meena: await person('Meena Rao', '9880044444')
  };
  const id = (who) => people[who].id;
  const start = on(-3, 11);
  const payload = { table: 'Leases', data: {
    property_id: prop.id, unit_id: unit.id, tenant_id: id('anita'), start_date: start,
    rent_amount: 12000, rent_day: 10, grace_days: 5, late_fee: 200, deposit_amount: 0, ...over },
    occupants: occupants ? occupants(id) : [
      { tenant_id: id('ravi'), role: 'Co-tenant' }, { tenant_id: id('kiran'), role: 'Co-tenant' },
      { tenant_id: id('meena'), role: 'Occupant', relationship: 'Parent' }] };
  if (shares) {
    payload.data.split_bills = true;
    payload.split = { effective_from: start, shares: Object.keys(shares).map(k => ({ tenant_id: id(k), share: shares[k] })) };
  }
  const lease = (await must('create', payload)).row;
  const candidate = async () => (await must('rentCandidates', {})).leases.find(x => x.lease_id === lease.id);
  /** What the screen sends back for one offered period. */
  const entry = (period, extra = {}) => ({ lease_id: lease.id, period_start: period.start, period_end: period.end,
                                          rent: period.amount, payers: period.payers, ...extra });
  const invoicesOf = async (ids) => (await box.readTable('Invoices')).filter(i => ids.includes(i.id));
  const itemsOf = async (invId) => (await box.readTable('InvoiceItems')).filter(i => i.invoice_id === invId);
  const byTenant = (list, who) => list.find(i => i.tenant_id === id(who));
  /** Issued on their due date, so the grace days have run out on the old ones. */
  const issuedWhenDue = (list) => box.query('update invoices set issue_date = due_date where id = any($1)', [list.map(i => i.id)]);
  return { box, c, must, on, people, id, lease, start, candidate, entry, invoicesOf, itemsOf, byTenant, issuedWhenDue };
}

console.log('\n— sharing out an amount —');

await check('₹10,001 at 50/50 is 5,000.50 each; 33.33/33.33/33.34 of ₹10,000 is 3,333 / 3,333 / 3,334', async () => {
  const half = splitAmount(10001, [{ tenant_id: 'A', share: 50 }, { tenant_id: 'B', share: 50 }], 'A');
  assert(half[0].amount === 5000.5 && half[1].amount === 5000.5, JSON.stringify(half));
  const thirds = splitAmount(10000, [{ tenant_id: 'A', share: 33.33 }, { tenant_id: 'B', share: 33.33 }, { tenant_id: 'C', share: 33.34 }], 'A');
  assert(thirds.map(x => x.amount).join() === '3333,3333,3334', JSON.stringify(thirds));
});

await check('the paisa rounding leaves goes to the largest share, the primary tenant on a tie', async () => {
  const odd = splitAmount(10, [{ tenant_id: 'A', share: 33.33 }, { tenant_id: 'B', share: 33.33 }, { tenant_id: 'C', share: 33.34 }], 'A');
  assert(odd.map(x => x.amount).join() === '3.33,3.33,3.34', JSON.stringify(odd));
  // 0.005 each rounds up to 0.01 each: the paisa too many comes off the primary tenant
  const tie = splitAmount(0.01, [{ tenant_id: 'B', share: 50 }, { tenant_id: 'A', share: 50 }], 'A');
  assert(tie.find(x => x.tenant_id === 'A').amount === 0 && tie.find(x => x.tenant_id === 'B').amount === 0.01, JSON.stringify(tie));
  for (const total of [1, 99.99, 12345.67, 7]) {
    const parts = splitAmount(total, [{ tenant_id: 'A', share: 60 }, { tenant_id: 'B', share: 25 }, { tenant_id: 'C', share: 15 }], 'A');
    const sum = Math.round(parts.reduce((s, p) => s + p.amount, 0) * 100) / 100;
    assert(sum === total, total + ' shared out to ' + sum);
  }
});

await check('a period uses the split in force on its first day; a payer who left before it holds it', async () => {
  const splits = groupSplits([
    { effective_from: '2026-01-01', tenant_id: 'A', share: 60 }, { effective_from: '2026-01-01', tenant_id: 'B', share: 40 },
    { effective_from: '2026-10-01', tenant_id: 'A', share: 100 - 25 }, { effective_from: '2026-10-01', tenant_id: 'C', share: 25 }]);
  assert(splitFor(splits, '2025-12-31') === null, 'split before any shares');
  assert(splitFor(splits, '2026-09-30').effective_from === '2026-01-01', 'wrong split for September');
  assert(splitFor(splits, '2026-10-01').effective_from === '2026-10-01', 'wrong split for October');
  const lease = { tenant_id: 'A' };
  const occupants = [{ tenant_id: 'B', role: 'Co-tenant', move_out_date: '2026-09-30' }];
  assert(splitHold(splits[0], lease, occupants, '2026-09-11') === null, 'held while B still lived there');
  const held = splitHold(splits[0], lease, occupants, '2026-10-11');
  assert(held && held.reason === 'moved_out' && held.tenant_id === 'B', JSON.stringify(held));
  assert(splitHold(splits[0], lease, [], '2026-02-01').reason === 'not_on_lease', 'a payer off the lease was not caught');
});

console.log('\n— setting the shares —');

await check('turning split bills on needs the shares, and they must add up to 100', async () => {
  const { c, must, lease, id, start } = await flat();
  const bare = await c('update', { table: 'Leases', id: lease.id, data: { split_bills: true } });
  assert(!bare.ok && /share/.test(bare.error), 'turned on without shares: ' + bare.error);
  const short = await c('update', { table: 'Leases', id: lease.id, data: { split_bills: true },
    split: { effective_from: start, shares: [{ tenant_id: id('anita'), share: 60 }, { tenant_id: id('ravi'), share: 30 }] } });
  assert(!short.ok && /add up to 90%/.test(short.error), short.error || 'accepted 90%');
  await must('update', { table: 'Leases', id: lease.id, data: { split_bills: true },
    split: { effective_from: start, shares: [{ tenant_id: id('anita'), share: 60 }, { tenant_id: id('ravi'), share: 40 }] } });
  const boot = (await c('bootstrap', { lean: true })).data;
  const l = boot.leases.find(x => x.id === lease.id);
  assert(l.split_bills === true && l._splits.length === 1 && l._splits[0].shares.length === 2, JSON.stringify(l._splits));
  assert(l._split_attention && l._split_attention.reason === 'new_cotenant' && l._split_attention.tenant_id === id('kiran'),
         'Kiran pays nothing and is not flagged: ' + JSON.stringify(l._split_attention));
});

await check('an occupant cannot pay a share, nor someone moving in after the shares start', async () => {
  const { c, lease, id, start, on } = await flat();
  const occ = await c('update', { table: 'Leases', id: lease.id, data: { split_bills: true },
    split: { effective_from: start, shares: [{ tenant_id: id('anita'), share: 50 }, { tenant_id: id('meena'), share: 50 }] } });
  assert(!occ.ok && /Occupant/.test(occ.error), occ.error || 'an occupant pays');
  await c('saveOccupants', { lease_id: lease.id, occupants: [] });
  const late = await c('update', { table: 'Leases', id: lease.id, data: { split_bills: true },
    occupants: [{ tenant_id: id('ravi'), role: 'Co-tenant', move_in_date: on(-1, 1) }],
    split: { effective_from: start, shares: [{ tenant_id: id('anita'), share: 50 }, { tenant_id: id('ravi'), share: 50 }] } });
  assert(!late.ok && /moves in/.test(late.error), late.error || 'charged before moving in');
});

await check('a lease billed to the primary alone can still split its older months never billed', async () => {
  const { c, must, candidate, entry, lease, id, start, byTenant } = await flat();
  const now = (await candidate()).periods[2];
  await must('generateRent', { mode: 'issue', invoices: [entry(now)] });
  const res = await c('update', { table: 'Leases', id: lease.id, data: { split_bills: true },
    split: { effective_from: start, shares: [{ tenant_id: id('anita'), share: 50 }, { tenant_id: id('ravi'), share: 50 }] } });
  assert(res.ok, res.error);
  const old = (await candidate()).periods[0];
  assert(old.payers && old.payers.length === 2, JSON.stringify(old));
  const billed = await must('generateRent', { mode: 'issue', invoices: [entry(old)] });
  assert(byTenant(billed.created, 'ravi').total === 6000, billed.created.map(i => i.total).join());
});

await check('split rows are changed only through Update shares', async () => {
  const { c, lease, id, start } = await flat({ shares: { anita: 60, ravi: 40 } });
  const res = await c('create', { table: 'LeaseSplits', data: { lease_id: lease.id, effective_from: start, tenant_id: id('kiran'), share: 10 } });
  assert(!res.ok && /Update shares/.test(res.error), res.error || 'written directly');
});

console.log('\n— billing a split lease —');

await check('the worked example: Anita 60 / Ravi 40, EB, a charge for Ravi only and Anita’s late fee', async () => {
  const { must, candidate, entry, invoicesOf, itemsOf, byTenant, id, issuedWhenDue } = await flat({ shares: { anita: 60, ravi: 40 } });
  let cand = await candidate();
  assert(cand.split_bills && cand.periods.length === 3, 'periods ' + cand.periods.length);
  const [first, , current] = cand.periods;
  assert(first.payers.map(p => p.share).join() === '60,40', JSON.stringify(first.payers));
  // the oldest month first, so there is an overdue invoice of Anita's to charge
  const old = await must('generateRent', { mode: 'issue', invoices: [entry(first)] });
  assert(old.created.length === 2, 'one invoice per person: ' + old.created.length);
  await issuedWhenDue(old.created);
  const anitaOld = byTenant(old.created, 'anita');
  assert(anitaOld.total === 7200 && anitaOld.split_share === 60 && byTenant(old.created, 'ravi').total === 4800,
         old.created.map(i => i.tenant_id + ' ' + i.total).join());

  cand = await candidate();
  const fees = cand.late_fees;
  const feeA = fees.find(f => f.invoice_id === anitaOld.id), feeR = fees.find(f => f.tenant_id === id('ravi'));
  assert(feeA && feeA.fee === 120 && feeR && feeR.fee === 80, 'late fees ' + JSON.stringify(fees));
  const now = cand.periods.find(p => p.start === current.start);
  const res = await must('generateRent', { mode: 'issue', invoices: [entry(now, {
    extras: [{ description: 'EB bill · 120 units', category: 'Electricity', quantity: 120, unit_amount: 8, tax_rate: 0 },
             { description: 'Key replacement', category: 'Other', quantity: 1, unit_amount: 500, for_tenant: id('ravi') }],
    late_fees: [anitaOld.id] })] });
  const [a, r] = [byTenant(res.created, 'anita'), byTenant(res.created, 'ravi')];
  assert(a.total === 7896 && r.total === 5684, 'Anita ' + a.total + ', Ravi ' + r.total);
  const aItems = await itemsOf(a.id), rItems = await itemsOf(r.id);
  assert(aItems.some(i => i.category === 'Late Fee' && i.amount === 120 && i.late_fee_for === anitaOld.id), 'Anita\'s late fee');
  assert(!rItems.some(i => i.category === 'Late Fee'), 'Ravi was charged Anita\'s late fee');
  assert(rItems.some(i => i.description === 'Key replacement' && i.amount === 500) &&
         !aItems.some(i => i.description === 'Key replacement'), 'the key charge was shared');
  assert(aItems.some(i => /60% of 12,000/.test(i.description) && i.amount === 7200), aItems.map(i => i.description).join(' | '));
  assert(aItems.some(i => i.category === 'Electricity' && i.amount === 576) && rItems.some(i => i.category === 'Electricity' && i.amount === 384),
         'EB not shared by share');
  // the EB rate is still suggested next time
  assert((await candidate()).last_eb_rate === 8, 'EB rate lost on a split invoice');
  void invoicesOf;
});

await check('each person pays their own invoice: one paid, the other still owed; an overpayment never crosses', async () => {
  const { c, must, candidate, entry, invoicesOf, byTenant } = await flat({ shares: { anita: 60, ravi: 40 } });
  const cand = await candidate();
  const res = await must('generateRent', { mode: 'issue', invoices: [entry(cand.periods[0]), entry(cand.periods[1])] });
  assert(res.created.length === 4, 'created ' + res.created.length);
  const [aFirst, rFirst] = [byTenant(res.created, 'anita'), byTenant(res.created, 'ravi')];
  await must('recordPayment', { invoice_id: aFirst.id, amount: 7200, payment_date: cand.periods[0].end, method: 'UPI' });
  let [a, r] = await invoicesOf([aFirst.id, rFirst.id]).then(l => [l.find(i => i.id === aFirst.id), l.find(i => i.id === rFirst.id)]);
  assert(a.status === 'Paid' && r.balance === 4800 && r.status !== 'Paid', 'Anita ' + a.status + ', Ravi ' + r.status);
  // Ravi owes 4,800 × 2; more than that is refused, and it never pays Anita's month
  const over = await c('recordPayment', { invoice_id: rFirst.id, amount: 9601, method: 'UPI' });
  assert(!over.ok && /more than/.test(over.error), over.error || 'accepted more than Ravi owes');
  await must('recordPayment', { invoice_id: rFirst.id, amount: 9600, method: 'UPI' });
  const all = await invoicesOf(res.created.map(i => i.id));
  assert(all.filter(i => i.tenant_id === rFirst.tenant_id).every(i => i.status === 'Paid'), 'Ravi\'s months not both paid');
  assert(all.find(i => i.tenant_id === aFirst.tenant_id && i.id !== aFirst.id).balance === 7200, 'Ravi\'s money reached Anita');
});

await check('a rent share can be adjusted, with a reason, and a charge for someone not paying is refused', async () => {
  const { c, must, candidate, entry, byTenant, itemsOf, id } = await flat({ shares: { anita: 60, ravi: 40 } });
  const p = (await candidate()).periods[2];
  const whole = await c('generateRent', { mode: 'issue', invoices: [entry(p, { adjust: { amount: 10000, reason: 'x' } })] });
  assert(!whole.ok && /each person/.test(whole.error), whole.error || 'a whole-lease adjustment on a split');
  const noReason = await c('generateRent', { mode: 'issue', invoices: [entry(p, { adjusts: [{ tenant_id: id('ravi'), amount: 4000 }] })] });
  assert(!noReason.ok && /reason/.test(noReason.error), noReason.error || 'adjusted without a reason');
  const stranger = await c('generateRent', { mode: 'issue', invoices: [entry(p, {
    extras: [{ description: 'Parking', category: 'Parking', quantity: 1, unit_amount: 300, for_tenant: id('kiran') }] })] });
  assert(!stranger.ok && /not paying/.test(stranger.error), stranger.error || 'charged Kiran, who pays no share');
  const res = await must('generateRent', { mode: 'issue', invoices: [entry(p, {
    adjusts: [{ tenant_id: id('ravi'), amount: 4000, reason: 'smaller room this month' }] })] });
  const r = byTenant(res.created, 'ravi');
  assert(r.total === 4000 && byTenant(res.created, 'anita').total === 7200, 'Ravi ' + r.total);
  assert((await itemsOf(r.id)).some(i => i.description === 'Rent adjustment' && i.amount === -800), 'no adjustment line');
});

await check('drafts are one per person, issued separately', async () => {
  const { must, candidate, entry, byTenant, invoicesOf } = await flat({ shares: { anita: 50, ravi: 50 } });
  const res = await must('generateRent', { mode: 'draft', invoices: [entry((await candidate()).periods[2])] });
  assert(res.created.length === 2 && res.created.every(i => i.status === 'Draft'), JSON.stringify(res.created.map(i => i.status)));
  await must('issueDrafts', { ids: [byTenant(res.created, 'ravi').id] });
  const [a, r] = await invoicesOf(res.created.map(i => i.id)).then(l => [byTenant(l, 'anita'), byTenant(l, 'ravi')]);
  assert(a.status === 'Draft' && r.status !== 'Draft', 'Anita ' + a.status + ', Ravi ' + r.status);
});

await check('a period is never billed twice, whoever’s invoice was voided', async () => {
  const { must, candidate, entry, byTenant } = await flat({ shares: { anita: 60, ravi: 40 } });
  const p = (await candidate()).periods[2];
  const res = await must('generateRent', { mode: 'issue', invoices: [entry(p)] });
  await must('voidInvoice', { id: byTenant(res.created, 'ravi').id, reason: 'wrong' });
  const again = await must('generateRent', { mode: 'issue', invoices: [entry(p)] });
  assert(again.created.length === 0 && /already billed/.test(again.skipped[0].reason), JSON.stringify(again));
});

await check('shares changed after the screen opened: the lease is skipped, not billed at shares nobody saw', async () => {
  const { must, candidate, entry, lease, id, on } = await flat({ shares: { anita: 60, ravi: 40 } });
  const p = (await candidate()).periods[2];
  await must('saveSplit', { lease_id: lease.id, effective_from: on(-3, 12),
    shares: [{ tenant_id: id('anita'), share: 50 }, { tenant_id: id('ravi'), share: 50 }] });
  const res = await must('generateRent', { mode: 'issue', invoices: [entry(p)] });
  assert(res.created.length === 0 && /shares on the lease changed/.test(res.skipped[0].reason), JSON.stringify(res));
});

console.log('\n— someone moves out —');

await check('the Kiran example: shares are not re-spread, later months wait, and new shares bill them', async () => {
  const { c, must, candidate, entry, lease, id, on } = await flat({ shares: { anita: 60, ravi: 20, kiran: 20 } });
  // Kiran leaves between the second month's start and this month's
  const occ = (await c('bootstrap', { lean: true })).data.leases.find(l => l.id === lease.id)._occupants;
  await must('saveOccupants', { lease_id: lease.id, occupants: occ.map(o =>
    o.tenant_id === id('kiran') ? { ...o, move_out_date: on(-1, 5) } : o) });
  const l = (await c('bootstrap', { lean: true })).data.leases.find(x => x.id === lease.id);
  assert(l._split_attention.reason === 'moved_out' && l._split_attention.from === on(-1, 6), JSON.stringify(l._split_attention));
  assert(l._splits.length === 1, 'the shares were changed without asking');

  let cand = await candidate();
  const [, second, third] = cand.periods;
  assert(!second.held && second.payers.length === 3, 'the month Kiran started in is held: ' + JSON.stringify(second));
  assert(third.held && third.held.reason === 'moved_out', 'the month after Kiran left is not held: ' + JSON.stringify(third));
  const held = await must('generateRent', { mode: 'issue', invoices: [entry(third)] });
  assert(held.created.length === 0 && /moved out/.test(held.skipped[0].reason), JSON.stringify(held));
  const before = await must('generateRent', { mode: 'issue', invoices: [entry(second)] });
  assert(before.created.length === 3, 'the month before the move-out: ' + before.created.length + ' invoices');

  // a billed month keeps its shares: new ones cannot start on or before it
  const early = await c('saveSplit', { lease_id: lease.id, effective_from: second.start,
    shares: [{ tenant_id: id('anita'), share: 75 }, { tenant_id: id('ravi'), share: 25 }] });
  assert(!early.ok && /already billed/.test(early.error), early.error || 'a billed month re-split');
  await must('saveSplit', { lease_id: lease.id, effective_from: on(-1, 6), reason: 'Kiran moved out',
    shares: [{ tenant_id: id('anita'), share: 75 }, { tenant_id: id('ravi'), share: 25 }] });
  cand = await candidate();
  const now = cand.periods.find(p => p.start === third.start);
  assert(!now.held && now.payers.map(p => p.share).join() === '75,25', JSON.stringify(now));
  const res = await must('generateRent', { mode: 'issue', invoices: [entry(now)] });
  assert(res.created.map(i => i.total).sort((a, b) => a - b).join() === '3000,9000', res.created.map(i => i.total).join());
});

await check('a lease whose every waiting month is held says it needs new shares', async () => {
  const { c, must, candidate, entry, lease, id, on } = await flat({ shares: { anita: 50, kiran: 50 } });
  await must('generateRent', { mode: 'issue', invoices: [entry((await candidate()).periods[0])] });
  const occ = (await c('bootstrap', { lean: true })).data.leases.find(l => l.id === lease.id)._occupants;
  await must('saveOccupants', { lease_id: lease.id, occupants: occ.map(o =>
    o.tenant_id === id('kiran') ? { ...o, move_out_date: on(-2, 10) } : o) });
  assert((await candidate()).state === 'split_update_needed', 'state ' + (await candidate()).state);
});

console.log('\n— the rest of the lease —');

await check('after a primary swap, each person keeps their share', async () => {
  const { must, candidate, entry, lease, id, byTenant } = await flat({ shares: { anita: 60, ravi: 40 } });
  await must('setPrimaryTenant', { lease_id: lease.id, tenant_id: id('ravi') });
  const p = (await candidate()).periods[2];
  assert(!p.held, 'held after the swap: ' + JSON.stringify(p.held));
  const res = await must('generateRent', { mode: 'issue', invoices: [entry(p)] });
  assert(byTenant(res.created, 'anita').total === 7200 && byTenant(res.created, 'ravi').total === 4800,
         res.created.map(i => i.tenant_id + ' ' + i.total).join());
});

await check('the late fee is only a share: charged on the overdue invoice itself too', async () => {
  const { must, candidate, entry, byTenant, itemsOf, issuedWhenDue } = await flat({ shares: { anita: 60, ravi: 40 } });
  const res = await must('generateRent', { mode: 'issue', invoices: [entry((await candidate()).periods[0])] });
  await issuedWhenDue(res.created);
  const r = byTenant(res.created, 'ravi');
  await must('chargeLateFee', { invoice_id: r.id });
  assert((await itemsOf(r.id)).some(i => i.category === 'Late Fee' && i.amount === 80), 'not 40% of ₹200');
});

await check('settling the deposit clears a co-tenant’s unpaid share on the lease', async () => {
  const { must, candidate, entry, lease, byTenant } = await flat({ shares: { anita: 60, ravi: 40 },
    lease: { deposit_amount: 30000, deposit_status: 'Held' } });
  const res = await must('generateRent', { mode: 'issue', invoices: [entry((await candidate()).periods[0])] });
  const settled = await must('settleDeposit', { lease_id: lease.id, apply_to_arrears: true });
  assert(settled.applied.some(a => a.invoice_id === byTenant(res.created, 'ravi').id), 'Ravi\'s share was not cleared');
});

await check('renewing carries the switch and the latest shares, from the renewal’s first day', async () => {
  const { c, must, lease, on } = await flat({ shares: { anita: 60, ravi: 40 }, lease: { end_date: '' } });
  await must('update', { table: 'Leases', id: lease.id, data: { end_date: on(0, 10) } });
  const res = await must('renewLease', { id: lease.id, end_date: on(12, 10) });
  const l = (await c('bootstrap', { lean: true })).data.leases.find(x => x.id === res.lease.id);
  assert(l.split_bills === true && l._splits.length === 1 && l._splits[0].effective_from === on(0, 11) &&
         l._splits[0].shares.map(s => s.share).join() === '60,40', JSON.stringify(l._splits));
});

await check('a lease without split bills is billed to the primary tenant alone, as before', async () => {
  const { must, candidate, entry, id } = await flat();
  const p = (await candidate()).periods[2];
  assert(!p.payers, 'payers on an unsplit lease');
  const res = await must('generateRent', { mode: 'issue', invoices: [entry(p)] });
  assert(res.created.length === 1 && res.created[0].tenant_id === id('anita') && res.created[0].total === 12000 &&
         res.created[0].split_share === '', JSON.stringify(res.created));
});

await closeAll();
console.log('\n' + '─'.repeat(56));
if (failures) { console.log(failures + ' OF ' + (failures + passed) + ' SPLIT CHECKS FAILED'); process.exit(1); }
console.log('ALL ' + passed + ' SPLIT CHECKS PASSED');
