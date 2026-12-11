import { el, icon, money, date, badge, today, daysBetween, whatsappLink, emptyState, confirmDialog, toast,
         safeUrl, modal } from '../ui.js';
import { store } from '../store.js';
import { entities, tableFields, fieldByKey, rentDayLabel } from '../schema.js';
import { navigate, refreshView } from '../router.js';
import { dataTable } from '../components/table.js';
import { openEntityForm } from '../components/form.js';
import { termMilestones } from '../components/detail.js';
import { progressRing } from '../components/cards.js';
import { detailPage, stat, statRow, panel, props, schemaProps, facts, notice, tabs, recordList, invoiceRow,
         paymentRow, leaseRow, ticketRow, documentRow, termProgress, entityCard, timeline, eventsFor, ref,
         copyable, avatar, hrefFor, DOC_ENTITY, awaiting } from '../components/detail.js';
import { recordPaymentFor, showInvoice, showReceipt, openInvoiceForm, voidInvoiceFor,
         invoiceMessage } from './invoices.js';
import { openRenewLease, openSettleDeposit, openRentIncrease, undoRentIncrease } from './leases.js';
import { householdList, openOccupants } from '../components/occupants.js';
import { splitPanelBody, openUpdateShares, sharesText } from '../components/split.js';
import { openGenerateRent } from './rentrun.js';
import { addButton, tableAdd, panelActions, invoiceDefaults, addInvoice, addPayment, addDocument } from './adders.js';
import { api } from '../api.js';
import { feature } from '../features.js';

/** An API deployed before Generate rent: leave its panel out rather than show an error. */
const outdatedApi = (err) => (/Unknown action/.test(err.message) ? null : Promise.reject(err));

// ── shared by every record page ─────────────────────────────────────────────

export const OPEN = ['Unpaid', 'Partial', 'Overdue'];
export const sum = (rows, key = 'amount') => rows.reduce((s, r) => s + Number(r[key] || 0), 0);
export const newestFirst = (key) => (a, b) => String(b[key] || '').localeCompare(String(a[key] || ''));
/** What is still owed on a set of invoices. */
export const owed = (invoices) => sum(invoices.filter(i => OPEN.includes(i.status)), 'balance');
export const canPay = (i) => store.can('manager') && Number(i.balance) > 0 && !['Void', 'Draft'].includes(i.status);
export const country = () => store.settings.whatsapp_country_code || '91';
export const telHref = (phone) => 'tel:' + String(phone).replace(/[^\d+]/g, '');

export function btn(label, iconName, onClick, variant = 'btn-ghost') {
  return el('button', { class: 'btn ' + variant, type: 'button', onClick }, [icon(iconName, 16), ' ' + label]);
}
export const managerBtn = (...args) => (store.can('manager') ? btn(...args) : null);
export function linkBtn(label, iconName, href) {
  return el('a', { class: 'btn btn-ghost', href, target: '_blank', rel: 'noopener noreferrer' }, [icon(iconName, 16), ' ' + label]);
}
/** "View all" in a panel header, switching the page to that tab. */
export const viewAll = (go) => el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: go }, ['View all']);

/** Where a record's list lives. Invoices and payments share the Billing screen. */
const LIST_OF = { invoices: ['billing', 'Billing'], payments: ['billing?tab=payments', 'Billing'] };
const listOf = (entity) => LIST_OF[entity] || [entity, entities[entity].title];

export function missing(entity) {
  const def = entities[entity];
  const [path, title] = listOf(entity);
  return el('div', { class: 'view' }, [
    el('h1', { text: def.singular + ' not found' }),
    emptyState(`This ${def.singular.toLowerCase()} does not exist, or it has been deleted.`,
      el('a', { class: 'btn btn-primary', href: '#/' + path }, ['Back to ' + title.toLowerCase()]))
  ]);
}

/** Delete a record from its own page, then go back to the list it came from. */
export function deleteBtn(entity, row) {
  if (!store.can('admin')) return null;
  const def = entities[entity];
  return el('button', {
    class: 'btn btn-ghost danger-text', type: 'button',
    onClick: async () => {
      const ok = await confirmDialog({
        title: `Delete ${def.singular.toLowerCase()} ${row.id}?`,
        message: 'This removes the record permanently. Linked records are not deleted.',
        confirmLabel: 'Delete'
      });
      if (!ok) return;
      try { await store.remove(entity, row.id); toast(`${def.singular} deleted`, 'ok'); navigate(listOf(entity)[0]); }
      catch (err) { toast(err.message, 'danger'); }
    }
  }, [icon('trash', 16), ' Delete']);
}

// ── related-record tables, used inside tabs ─────────────────────────────────

const columnsWithout = (entity, hide) => tableFields(entity).filter(c => !hide.includes(c.key));
const facet = (entity, key, label) => {
  const f = fieldByKey(entity, key);
  return f && f.options ? [{ key, label, options: f.options }] : [];
};

// Each takes `source` — { scope, preset, filters } — and the server pages it,
// newest first unless the reader sorts by a column.

export function invoiceTable(source, { hide = [], exportName, add } = {}) {
  return dataTable({
    entity: 'invoices', source, add,
    columns: columnsWithout('invoices', hide), filters: facet('invoices', 'status', 'All statuses'),
    onRowClick: (r) => navigate('invoices/' + r.id), exportName, emptyMessage: 'No invoices yet.',
    actions: [
      { label: 'View / print', icon: 'receipt', onClick: (r) => showInvoice(r) },
      { label: 'Record payment', icon: 'card', visible: canPay, onClick: (r) => recordPaymentFor(r, () => refreshView()) }
    ]
  });
}

export function paymentTable(source, { hide = [], exportName, searchText, add } = {}) {
  return dataTable({
    entity: 'payments', source, searchText, add,
    columns: columnsWithout('payments', hide), filters: facet('payments', 'method', 'All methods'),
    onRowClick: (r) => navigate('payments/' + r.id), exportName, emptyMessage: 'No payments yet.',
    actions: [{ label: 'Receipt', icon: 'receipt', onClick: (r) => showReceipt(r) }]
  });
}

export function leaseTable(rows, { hide = [], add } = {}) {
  return dataTable({
    entity: 'leases', rows: rows.slice().sort(newestFirst('start_date')), add,
    columns: columnsWithout('leases', hide), filters: facet('leases', 'status', 'All statuses'),
    onRowClick: (r) => navigate('leases/' + r.id), emptyMessage: 'No leases yet.'
  });
}

export function ticketTable(source, { hide = [], add } = {}) {
  return dataTable({
    entity: 'maintenance', source, add,
    columns: columnsWithout('maintenance', hide), filters: facet('maintenance', 'status', 'All statuses'),
    onRowClick: (r) => navigate('maintenance/' + r.id), emptyMessage: 'No maintenance tickets.'
  });
}

export function expenseTable(source, { hide = [], add } = {}) {
  return dataTable({
    entity: 'expenses', source, add,
    columns: columnsWithout('expenses', hide), filters: facet('expenses', 'category', 'All categories'),
    onRowClick: (r) => navigate('expenses/' + r.id), emptyMessage: 'No expenses recorded.'
  });
}

export function documentTable(source, { add } = {}) {
  return dataTable({
    entity: 'documents', source, add,
    filters: facet('documents', 'category', 'All categories'),
    onRowClick: (r) => navigate('documents/' + r.id), emptyMessage: 'No documents linked.'
  });
}

export function expenseRow(e) {
  return el('a', { class: 'rec-row', href: hrefFor('expenses', e.id) }, [
    el('span', { class: 'rec-icon tone-warn' }, [icon('wallet', 15)]),
    el('span', { class: 'rec-main' }, [
      el('strong', { text: e.description || e.category || 'Expense' }),
      el('small', { class: 'muted', text: [e.category, e.vendor].filter(Boolean).join(' · ') })
    ]),
    el('span', { class: 'rec-side' }, [
      el('strong', { class: 'num', text: money(e.amount) }),
      el('small', { class: 'muted', text: date(e.date) })
    ])
  ]);
}

// ── cards that stand for a related record ───────────────────────────────────

export function tenantCard(tenant) {
  if (!tenant) return el('p', { class: 'muted', text: 'No tenant on record.' });
  const due = store.owedBy('tenants', tenant.id);
  return entityCard({
    entity: 'tenants', id: tenant.id, lead: avatar({ name: tenant.full_name, size: 'md' }),
    title: tenant.full_name, sub: tenant.occupation || tenant.status,
    rows: [
      ['Phone', tenant.phone ? copyable(tenant.phone, { label: 'Phone', href: telHref(tenant.phone) }) : null],
      ['Outstanding', el('span', { class: due > 0 ? 'neg' : 'pos', text: money(due) })],
      ['Email', tenant.email ? copyable(tenant.email, { label: 'Email', href: 'mailto:' + tenant.email }) : null, null, true]
    ]
  });
}

export function unitCard(unit) {
  if (!unit) return el('p', { class: 'muted', text: 'No unit on record.' });
  return entityCard({
    entity: 'units', id: unit.id, lead: avatar({ iconName: 'grid', size: 'md' }),
    title: unit.unit_number, sub: ref('properties', unit.property_id),
    rows: [
      ['Layout', [unit.bedrooms ? unit.bedrooms + ' BR' : null, unit.area_sqft ? unit.area_sqft + ' sq ft' : null,
                  unit.furnishing].filter(Boolean).join(' · ') || null],
      ['Market rent', money(unit.rent_amount)],
      ['Status', badge(unit.status)]
    ]
  });
}

export function leaseCard(lease) {
  if (!lease) return el('p', { class: 'muted', text: 'No lease on record.' });
  return entityCard({
    entity: 'leases', id: lease.id, lead: avatar({ iconName: 'file', size: 'md' }),
    title: 'Lease ' + lease.id, sub: [badge(lease.status), ' ', lease.frequency || 'Monthly', ' billing'],
    rows: [
      ['Rent', money(store.currentRent(lease)) + ' / mo'],
      lease.rent_day ? ['Rent day', rentDayLabel(lease.rent_day)] : null,
      ['Deposit held', money(store.depositLedger(lease).held)],
      ['Escalation', Number(lease.escalation_pct) ? lease.escalation_pct + '% yearly' : 'None']
    ],
    footer: termProgress(lease)
  });
}

// ── lease ───────────────────────────────────────────────────────────────────

/**
 * The lease's next rent increase in a word: approved and still to start, or
 * waiting for a decision. Null when nothing is coming.
 */
function nextIncreaseText(lease) {
  const t = today();
  const ahead = store.increasesOf(lease).filter(x => x.decision === 'Approved' && x.anniversary > t)[0];
  if (ahead) return `${date(ahead.anniversary)} → ${money(ahead.new_rent)} · approved`;
  const p = store.pendingIncrease(lease);
  return p ? `${date(p.anniversary)} · ${money(p.suggested)} suggested · not approved` : null;
}

/**
 * The increase waiting for a decision, when it is due within a month or has
 * passed — on a running lease, where it still changes what is billed.
 */
function increaseNotice(lease, again) {
  const p = store.pendingIncrease(lease);
  if (!p || !['Active', 'Upcoming'].includes(lease.status)) return null;
  const days = daysBetween(today(), p.anniversary);
  if (days > 30) return null;
  const decide = store.can('manager') ? btn('Decide', 'check', () => openRentIncrease(lease, { onDone: again })) : null;
  return notice(days <= 0
    ? `The ${p.pct}% yearly increase from ${date(p.anniversary)} has not been decided, so ${money(p.current)} is still billed.`
    : `The ${p.pct}% yearly increase from ${date(p.anniversary)} (${money(p.suggested)} suggested) is waiting for a decision. ` +
      `Until it is approved the rent stays ${money(p.current)}.`, days <= 0 ? 'danger' : 'warn', decide);
}

/** Every yearly increase decided on the lease, newest first; the latest can be undone. */
function increaseHistory(lease, again) {
  const list = store.increasesOf(lease).reverse();
  if (!list.length) return null;
  return el('div', { class: 'stack' }, [
    el('h4', { text: 'Yearly increases' }),
    recordList(list, (x, i) => el('div', { class: 'rec-row' }, [
      el('span', { class: 'rec-icon tone-' + (x.decision === 'Approved' ? 'ok' : 'muted') }, [icon(x.decision === 'Approved' ? 'check' : 'ban', 15)]),
      el('span', { class: 'rec-main' }, [
        el('strong', { text: `${date(x.anniversary)} · ` + (x.decision === 'Approved' ? `${money(x.new_rent)} / mo` : 'skipped') }),
        el('small', { class: 'muted', text: [x.note, x.created_by && x.created_by !== 'system' ? 'by ' + x.created_by : null]
          .filter(Boolean).join(' · ') || (x.created_by === 'system' ? 'Applied automatically before increases needed approval' : '') })
      ]),
      i === 0 && store.can('manager')
        ? el('span', { class: 'rec-side' }, [btn('Undo', 'renew', () => undoRentIncrease(lease, x, { onDone: again }), 'btn-ghost btn-sm')])
        : null
    ]))
  ]);
}

/**
 * Where a lease's rent billing stands: what can be raised now, or when the
 * next invoice can be, and how its rent is made up. Managers only — it is
 * worked out by the server with Generate rent's own rules.
 */
function rentPanel(lease, again) {
  if (!store.can('manager') || !['Active', 'Upcoming', 'Expired', 'Terminated'].includes(lease.status)) return null;
  const range = (a, b) => (a === b ? date(a) : `${date(a)} – ${date(b)}`);
  return awaiting(() => api('rentCandidates', {}).catch(outdatedApi), (res) => {
    if (!res) return el('span');
    const c = res.leases.find(x => x.lease_id === lease.id);
    if (!c) return el('span');
    const raise = btn('Raise now', 'bolt', () => openGenerateRent({ leaseId: lease.id }), 'btn-primary');
    const lines = (p) => el('div', { class: 'rent-lines' }, p.lines.map(l => el('div', { class: 'kv' }, [
      el('span', { text: l.month_days ? `${range(l.start, l.end)} · ${l.days} of ${l.month_days} days` : range(l.start, l.end) }),
      el('strong', { text: money(l.amount) })
    ])));
    let content, action = null;
    if (c.state === 'missing_rent_day') {
      content = notice('This lease has no rent day, so its rent cannot be generated. Edit the lease to set one.', 'warn',
                       btn('Edit lease', 'edit', () => openEntityForm('leases', lease, { onSaved: again })));
    } else if (c.state === 'open_termination') {
      content = notice('Terminated, but the end date is not the day the tenant left. Set it to bill the final days.', 'warn',
                       btn('Edit lease', 'edit', () => openEntityForm('leases', lease, { onSaved: again })));
    } else if (c.state === 'split_update_needed') {
      const held = c.periods[0].held;
      content = notice(`${store.label('tenants', held.tenant_id)} ${held.reason === 'moved_out' ? 'moved out on ' + date(held.move_out_date) : 'is no longer a co-tenant'}` +
                       ' and still has a share, so the rent waits until the shares are updated.', 'warn',
                       store.can('manager') ? btn('Update shares', 'users', () => openUpdateShares(lease, { onDone: again })) : null);
    } else if (c.state === 'ready' || c.state === 'backlog') {
      const open = c.periods.filter(p => !p.held);
      const current = open.filter(p => p.kind === 'current');
      const backlog = open.filter(p => p.kind === 'backlog');
      const first = current[0] || backlog[0];
      content = el('div', { class: 'stack' }, [
        el('p', { class: 'pay-progress-text' }, [
          el('strong', { text: money(first.amount) }), ` for ${range(first.start, first.end)}, due ${date(first.due)}`,
          backlog.length && current.length ? ` · and ${backlog.length} older unbilled period${backlog.length === 1 ? '' : 's'}` : ''
        ]),
        lines(first),
        first.payers ? el('p', { class: 'muted small', text: 'One invoice each: ' + sharesText(first.payers) + '.' }) : null,
        c.periods.some(p => p.held) ? el('p', { class: 'muted small neg', text: 'Later periods wait for new shares — see Rent split.' }) : null,
        c.late_fees.length ? el('p', { class: 'muted small', text: `${c.late_fees.length} late fee${c.late_fees.length === 1 ? '' : 's'} to decide on overdue invoices.` }) : null
      ]);
      action = raise;
    } else if (c.next) {
      content = el('div', { class: 'stack' }, [
        el('p', { class: 'pay-progress-text' }, [
          c.last_billed ? ['Billed to ', el('strong', { text: date(c.last_billed.end) }), ' · '] : null,
          'next ', el('strong', { text: money(c.next.amount) }), ` for ${range(c.next.start, c.next.end)}, due ${date(c.next.due)}`
        ].flat().filter(Boolean)),
        lines(c.next),
        el('p', { class: 'muted small', text: `It can be raised from ${date(c.next.raise_from)}.` })
      ]);
    } else {
      return el('span');
    }
    return panel('Rent billing', content, { action });
  }, { inline: true });
}

export function leaseDetail(id, ctx = {}) {
  const lease = store.byId('leases', id);
  if (!lease) return missing('leases');
  return awaiting(() => store.detail('leases', id), (summary) => leasePage(lease, summary, ctx));
}

/** @param s the lease's summary from the server (store.detail) */
function leasePage(lease, s, ctx) {
  const id = lease.id;
  const scope = { kind: 'lease', id };
  const tenant = store.byId('tenants', lease.tenant_id);
  const unit = store.byId('units', lease.unit_id);
  const ledger = store.depositLedger(lease);
  const outstanding = s.outstanding;
  const collected = s.collected;
  const rentNow = store.currentRent(lease);
  const left = lease.end_date ? daysBetween(today(), lease.end_date) : null;
  const renewedTo = store.leases.find(l => l.renewed_from === id);
  const nextIncrease = nextIncreaseText(lease);
  const again = () => refreshView();
  const canRenew = store.can('manager') && lease.end_date && lease.status !== 'Terminated' && !renewedTo;
  const alertDays = Number(store.settings.lease_expiry_alert_days || 45);
  const others = store.currentOccupants(lease);
  const manageOccupants = () => openOccupants(lease, {
    onDone: again,
    createPerson: (done) => openEntityForm('tenants', null, { onSaved: done })
  });

  const newInvoice = () => addInvoice(invoiceDefaults('lease', lease));
  const newPayment = () => addPayment(scope);

  let t = null;
  const lateFee = Number(lease.late_fee)
    ? money(lease.late_fee) + (Number(lease.grace_days) ? ` after ${lease.grace_days} day${Number(lease.grace_days) === 1 ? '' : 's'}` : '')
    : null;
  // Each thing is said once: the term, the rent and the deposit together here,
  // the actions in the page header, what waits on you above the tabs.
  const pendingRise = store.pendingIncrease(lease);
  const increaseOn = pendingRise ? pendingRise.anniversary
    : (store.increasesOf(lease).filter(x => x.decision === 'Approved' && x.anniversary > today())[0] || {}).anniversary;
  const termPct = lease.start_date && lease.end_date
    ? Math.min(100, Math.max(0, Math.round(daysBetween(lease.start_date, today()) / Math.max(1, daysBetween(lease.start_date, lease.end_date)) * 100)))
    : null;
  const pageNotices = [
    renewedTo
      ? notice(['Renewed as ', ref('leases', renewedTo.id, { text: renewedTo.id }),
                ` from ${date(renewedTo.start_date)}.`], 'info')
      : lease.status === 'Active' && left !== null && left <= alertDays
        ? notice(`This lease ends in ${left} day${left === 1 ? '' : 's'} (${date(lease.end_date)}).` +
                 (canRenew ? ' Use Renew above to carry it on.' : ''), 'warn')
        : null,
    increaseNotice(lease, again)
  ];
  const overview = () => el('div', { class: 'overview-grid' }, [
    el('div', { class: 'tab-stack' }, [
      panel('Term', el('div', { class: 'stack' }, [
        termMilestones(lease, increaseOn),
        facts([
          ['Rent now', money(rentNow) + ' / month'],
          rentNow !== Number(lease.rent_amount) ? ['Starting rent', money(lease.rent_amount) + ' / month'] : null,
          lease.frequency && lease.frequency !== 'Monthly' ? ['Billing', lease.frequency] : null,
          ['Rent day', rentDayLabel(lease.rent_day) || null],
          Number(lease.escalation_pct) ? ['Escalation', lease.escalation_pct + '% yearly, when approved'] : null,
          nextIncrease ? ['Next increase', nextIncrease] : null,
          ['Late fee', lateFee],
          ['GST on rent', Number(lease.gst_rate) ? lease.gst_rate + '%' : null],
          ['Security deposit', money(lease.deposit_amount)],
          ['Deposit received', money(ledger.received)],
          ledger.applied ? ['Applied to arrears', money(ledger.applied)] : null,
          ledger.refunded ? ['Deposit refunded', money(ledger.refunded)] : null,
          ['Deposit held now', money(ledger.held), ledger.held > 0 ? 'ok' : null],
          lease.notes ? ['Notes', el('span', { class: 'prewrap', text: lease.notes }), null, true] : null
        ]),
        increaseHistory(lease, again)
      ]), {
        className: 'term-panel',
        action: termPct !== null && lease.status === 'Active' ? badge(`${termPct}% served`, 'muted') : null
      }),
      rentPanel(lease, again),
      lease.split_bills === true
        ? panel('Rent split', splitPanelBody(lease, { onChanged: again }), {
            action: store.can('manager') ? el('button', { class: 'btn btn-ghost btn-sm', type: 'button',
                      onClick: () => openUpdateShares(lease, { onDone: again }) }, [icon('users', 14), ' Update shares']) : null
          })
        : null,
      panel('Recent invoices', recordList(s.recentInvoices, invoiceRow,
        { limit: 5, empty: 'No invoices on this lease yet.' }),
        { flush: true, count: s.counts.invoices, action: panelActions(
            addButton('New invoice', newInvoice), s.counts.invoices > 5 ? viewAll(() => t.select('invoices')) : null) }),
      panel('Recent payments', recordList(s.recentPayments, paymentRow, { limit: 5, empty: 'No payments yet.' }),
        { flush: true, count: s.counts.payments, action: panelActions(
            addButton('Record payment', newPayment, 'card'), s.counts.payments > 5 ? viewAll(() => t.select('payments')) : null) })
    ]),
    el('div', { class: 'tab-stack overview-aside' }, [
      panel('Occupants', householdList(lease, { onChanged: again }), {
        count: 1 + others.length,
        action: store.can('manager') ? el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: manageOccupants },
                                          [icon('users', 14), ' Manage']) : null
      }),
      awaiting(() => store.history('leases', id), (h) =>
        panel('Activity', timeline(eventsFor({ leases: [lease], invoices: h.invoices, payments: h.payments }), { limit: 6 }), {
          className: 'activity-panel',
          action: el('button', { class: 'go', type: 'button', title: 'All activity', 'aria-label': 'All activity',
                                 onClick: () => t.select('activity') }, [icon('arrow', 15)])
        }), { inline: true })
    ])
  ]);

  t = tabs([
    { key: 'overview', label: 'Overview', render: overview },
    { key: 'invoices', label: 'Invoices', count: s.counts.invoices,
      render: () => invoiceTable({ scope }, { hide: ['tenant_id', 'property_id', 'unit_id'], exportName: 'lease-' + id + '-invoices',
                                             add: tableAdd('New invoice', newInvoice) }) },
    { key: 'payments', label: 'Payments', count: s.counts.payments,
      render: () => paymentTable({ scope }, { hide: ['tenant_id', 'property_id'], exportName: 'lease-' + id + '-payments',
                                             add: tableAdd('Record payment', newPayment) }) },
    feature('documents') ? { key: 'documents', label: 'Documents', count: s.counts.documents,
      render: () => documentTable({ scope }, { add: tableAdd('Add document', () => addDocument('Lease', id)) }) } : null,
    { key: 'activity', label: 'Activity',
      render: () => awaiting(() => store.history('leases', id), (h) =>
        panel('Activity', timeline(eventsFor({ leases: [lease], invoices: h.invoices, payments: h.payments }))), { inline: true }) }
  ], { active: ctx.query?.tab, base: hrefFor('leases', id) });

  return detailPage({
    crumbs: [{ label: 'Leases', href: '#/leases' }, { label: id }],
    lead: avatar({ iconName: 'file' }),
    kind: 'Lease · ' + store.label('properties', lease.property_id),
    title: id,
    ring: termPct !== null && lease.status === 'Active' ? progressRing(termPct, 66, `${termPct}% of the term served`) : null,
    notices: pageNotices,
    badges: [badge(lease.status), lease.deposit_status ? badge('Deposit ' + lease.deposit_status.toLowerCase(),
             { Held: 'info', Refunded: 'ok', Pending: 'warn' }[lease.deposit_status] || 'muted') : null],
    subtitle: [ref('tenants', lease.tenant_id),
               others.length ? el('span', { class: 'occ-more', title: store.occupantNames(lease).join(', ') },
                                  [' +' + others.length]) : null,
               ' · ', ref('units', lease.unit_id)],
    meta: [
      copyable(id, { label: 'Lease ID', mono: true }),
      [icon('calendar', 14), `${date(lease.start_date)} – ${lease.end_date ? date(lease.end_date) : 'open-ended'}`],
      rentDayLabel(lease.rent_day) ? [icon('clock', 14), 'Rent due ' + (Number(lease.rent_day) === 31 ? 'last day of month' : 'on the ' + rentDayLabel(lease.rent_day))] : null,
      lease.renewed_from ? ['Renewal of ', ref('leases', lease.renewed_from, { text: lease.renewed_from })] : null
    ],
    actions: [
      canRenew ? btn('Renew', 'renew', () => openRenewLease(lease, { onDone: again })) : null,
      store.can('manager') && ledger.held > 0 ? btn('Settle deposit', 'wallet2', () => openSettleDeposit(lease, { onDone: again })) : null,
      managerBtn('Edit', 'edit', () => openEntityForm('leases', lease, { onSaved: again })),
      deleteBtn('leases', lease)
    ],
    stats: statRow([
      stat('Current rent', money(rentNow), null, 'per month' + (Number(lease.escalation_pct) ? ` · +${Number(lease.escalation_pct)}% yearly` : '')),
      stat('Outstanding', money(outstanding), outstanding > 0 ? 'danger' : 'ok', `${money(collected)} collected`),
      stat('Deposit held', money(ledger.held), null, ledger.held > 0 && ledger.held >= Number(lease.deposit_amount || 0) ? 'received in full'
           : ledger.held > 0 ? `of ${money(lease.deposit_amount)}` : 'none held'),
      lease.status === 'Active' && left !== null
        ? stat('Ends in', `${left} day${left === 1 ? '' : 's'}`, left <= alertDays ? 'warn' : null, date(lease.end_date))
        : stat(lease.status === 'Upcoming' ? 'Starts' : 'Ended', date(lease.status === 'Upcoming' ? lease.start_date : lease.end_date))
    ]),
    main: t.el
  });
}

// ── invoice ─────────────────────────────────────────────────────────────────

function lineItemsTable(inv, items) {
  const lines = items.length ? items
    : [{ description: inv.type || 'Charge', category: inv.type, quantity: 1, unit_amount: inv.amount, amount: inv.amount }];
  const gst = lines.some(i => Number(i.tax_rate) > 0);
  const cols = gst ? 5 : 4;
  const foot = (label, value, cls) => el('tr', { class: cls || null }, [
    el('td', { colspan: String(cols - 1), class: 'num foot-label', text: label }),
    el('td', { class: 'num', text: value })
  ]);
  const taxRows = [];
  if (Number(inv.tax)) {
    if (Number(inv.igst) > 0) taxRows.push(foot('IGST', money(inv.igst)));
    else if (Number(inv.cgst) > 0 || Number(inv.sgst) > 0) {
      taxRows.push(foot('CGST', money(inv.cgst)), foot('SGST / UTGST', money(inv.sgst)));
    } else taxRows.push(foot(gst ? 'GST' : 'Tax', money(inv.tax)));
  }
  return el('div', { class: 'table-scroll' }, [el('table', { class: 'data-table line-table' }, [
    el('thead', {}, [el('tr', {}, [
      el('th', { text: 'Description' }), el('th', { class: 'num', text: 'Qty' }),
      el('th', { class: 'num', text: 'Unit price' }), gst ? el('th', { class: 'num', text: 'GST' }) : null,
      el('th', { class: 'num', text: 'Amount' })
    ])]),
    el('tbody', {}, lines.map(it => el('tr', {}, [
      el('td', { class: 'wrap' }, [el('strong', { text: it.description }),
                                   it.category ? el('small', { class: 'muted block', text: it.category }) : null]),
      el('td', { class: 'num', text: String(Number(it.quantity) || 1) }),
      el('td', { class: 'num', text: money(it.unit_amount ?? it.amount) }),
      gst ? el('td', { class: 'num', text: (Number(it.tax_rate) || 0) + '%' }) : null,
      el('td', { class: 'num', text: money(it.amount) })
    ]))),
    el('tfoot', {}, [
      foot('Subtotal', money(inv.amount)),
      ...taxRows,
      foot('Total', money(inv.total || inv.amount), 'foot-strong'),
      foot('Paid', '− ' + money(inv.amount_paid)),
      foot('Balance due', money(inv.balance), 'foot-strong')
    ])
  ])]);
}

/**
 * The one line that says where an invoice stands: how much of it is paid, and
 * what is left and by when — with the bar filling as payments come in.
 */
function paymentProgress(inv, payments, dueIn) {
  if (['Void', 'Draft'].includes(inv.status)) return null;
  const total = Number(inv.total || inv.amount || 0);
  const paid = Number(inv.amount_paid || 0);
  const balance = Number(inv.balance || 0);
  const pct = total > 0 ? Math.min(100, Math.round(paid / total * 100)) : 0;
  const late = balance > 0 && inv.due_date && inv.due_date < today();
  const last = payments[0];
  const text = balance <= 0
    ? [el('strong', { text: 'Paid in full' }), last ? ` · last payment ${date(last.payment_date)}` : '']
    : [
        'Paid ', el('strong', { text: money(paid) }), ' of ', el('strong', { text: money(total) }), ' · ',
        el('strong', { class: late ? 'neg' : '', text: money(balance) }),
        late ? ` was due ${date(inv.due_date)}`
          : dueIn === 0 ? ' due today'
          : dueIn !== null ? ` due in ${dueIn} day${dueIn === 1 ? '' : 's'}` : ' due'
      ];
  return el('div', { class: 'pay-progress panel' }, [
    el('p', { class: 'pay-progress-text' }, text),
    el('div', { class: 'term-track', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100',
                'aria-valuenow': String(pct), 'aria-label': 'Share of the invoice paid' },
       [el('div', { class: 'term-fill' + (balance <= 0 ? ' tone-ok' : late ? ' tone-danger' : ''), style: `width:${pct}%` })])
  ]);
}

export function invoiceDetail(id) {
  return awaiting(() => store.detail('invoices', id),
                  (d) => (d.row ? invoicePage(d.row, d.items, d.payments, d.late_fee) : missing('invoices')));
}

/**
 * The late fee on an overdue invoice: never added by itself, so the page says
 * when one can be charged, and lets it be charged here or waived for good.
 */
function lateFeeNotice(inv, fee, again) {
  if (!fee) return null;
  if (fee.waived) return notice(['Late fee waived: ', fee.waived], 'muted');
  if (fee.charged_on && fee.charged_on !== inv.id) {
    return notice(['Late fee for this invoice charged on ', ref('invoices', fee.charged_on, { text: fee.charged_on }), '.'], 'info');
  }
  if (!fee.eligible || !store.can('manager')) return null;
  const charge = btn(`Add late fee ${money(fee.fee)}`, 'plus', async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try { await store.act('chargeLateFee', { invoice_id: inv.id }); toast('Late fee added', 'ok'); again(); }
    catch (err) { b.disabled = false; toast(err.message, 'danger'); }
  });
  const waive = btn('Waive…', 'ban', () => {
    const reason = el('textarea', { class: 'input', rows: 2, placeholder: 'e.g. medical emergency; paid late with notice' });
    const error = el('p', { class: 'form-error', hidden: true });
    modal({
      title: 'Waive late fee · ' + inv.id, width: 480,
      body: el('div', { class: 'stack' }, [error,
        el('p', { class: 'muted', text: `The ${money(fee.fee)} late fee will not be charged for this invoice, now or later. This is logged.` }),
        el('label', {}, ['Reason *', reason])]),
      actions: [{ label: 'Cancel' }, { label: 'Waive late fee', variant: 'btn-primary', onClick: async (e, close) => {
        if (!reason.value.trim()) { error.hidden = false; error.textContent = 'Give a reason.'; return; }
        e.currentTarget.disabled = true;
        try { await store.act('waiveLateFee', { invoice_id: inv.id, reason: reason.value.trim() }); close(); toast('Late fee waived', 'ok'); again(); }
        catch (err) { e.currentTarget.disabled = false; error.hidden = false; error.textContent = err.message; }
      } }]
    });
  });
  return notice(`Past its grace days since ${date(fee.from)}: a late fee of ${money(fee.fee)} can be charged. ` +
                'It is also offered on the tenant\'s next rent invoice.', 'warn',
                el('span', { class: 'action-bar' }, [charge, waive]));
}

/** @param items its line items, and `payments` those against it, newest first */
function invoicePage(inv, items, payments, lateFee) {
  const id = inv.id;
  const tenant = store.byId('tenants', inv.tenant_id);
  const open = OPEN.includes(inv.status);
  const late = open && inv.due_date && inv.due_date < today() ? daysBetween(inv.due_date, today()) : 0;
  const dueIn = open && inv.due_date && !late ? daysBetween(today(), inv.due_date) : null;
  const again = () => refreshView();
  const wa = tenant?.phone && inv.status !== 'Draft' ? whatsappLink(tenant.phone, invoiceMessage(inv, items), country()) : '';
  const period = inv.period_start ? `${date(inv.period_start)} – ${date(inv.period_end)}` : null;

  const events = [
    inv.status !== 'Draft' ? { date: inv.issue_date || inv.due_date, icon: 'receipt', tone: 'info', order: 0,
      title: 'Invoice issued', meta: 'Total ' + money(inv.total || inv.amount) } : null,
    inv.last_reminded ? { date: inv.last_reminded, icon: 'mail', tone: 'muted', order: 1, title: 'Reminder sent' } : null,
    late ? { date: inv.due_date, icon: 'alert', tone: 'danger', order: 1, title: 'Payment due — not received in full' } : null,
    ...payments.map(p => ({ date: p.payment_date, icon: 'card', tone: 'ok', order: 2,
      title: ['Payment ', ref('payments', p.id, { text: money(p.amount) }), ' received'],
      meta: [p.method, p.reference].filter(Boolean).join(' · ') }))
  ].filter(Boolean);

  const main = [
    inv.status === 'Void' ? notice(['This invoice is void and nothing is owed on it.',
                                    inv.notes ? el('small', { class: 'block', text: inv.notes }) : null], 'muted') : null,
    inv.status === 'Draft' ? notice('Draft — this invoice has not been issued to the tenant yet.', 'info',
                                    store.can('manager') ? btn('Edit & issue', 'edit', () => openInvoiceForm(inv, { onSaved: again, items })) : null) : null,
    late ? notice(`Overdue by ${late} day${late === 1 ? '' : 's'} — ${money(inv.balance)} still to collect.`, 'danger',
                  canPay(inv) ? btn('Record payment', 'card', () => recordPaymentFor(inv, again)) : null) : null,
    lateFeeNotice(inv, lateFee, again),
    paymentProgress(inv, payments, dueIn),
    panel('Line items', lineItemsTable(inv, items), { flush: true, count: items.length || 1 }),
    panel('Payments', recordList(payments, paymentRow, { empty: 'No payments recorded against this invoice.' }), {
      flush: true, count: payments.length,
      action: canPay(inv) ? el('button', { class: 'btn btn-ghost btn-sm', onClick: () => recordPaymentFor(inv, again) },
                               [icon('plus', 14), ' Record payment']) : null
    }),
    panel('Activity', timeline(events))
  ];

  return detailPage({
    crumbs: [{ label: 'Billing', href: '#/billing' }, { label: id }],
    lead: avatar({ iconName: 'receipt' }),
    kind: (inv.type || 'Invoice') + ' invoice',
    title: id,
    badges: [badge(inv.status)],
    subtitle: ['Billed to ', ref('tenants', inv.tenant_id), inv.unit_id ? [' · ', ref('units', inv.unit_id)] : null].flat().filter(Boolean),
    meta: [
      copyable(id, { label: 'Invoice ID', mono: true }),
      period ? [icon('clock', 14), period] : null,
      [icon('receipt', 14), 'Due ' + date(inv.due_date)]
    ],
    actions: [
      canPay(inv) ? btn('Record payment', 'card', () => recordPaymentFor(inv, again), 'btn-primary') : null,
      btn('Print / PDF', 'print', () => showInvoice(inv, { items, payments })),
      wa ? linkBtn('WhatsApp', 'whatsapp', wa) : null,
      store.can('manager') && inv.status !== 'Void' ? btn('Edit', 'edit', () => openInvoiceForm(inv, { onSaved: again, items })) : null,
      store.can('manager') && !['Void', 'Draft'].includes(inv.status) && !(Number(inv.amount_paid) > 0)
        ? el('button', { class: 'btn btn-ghost danger-text', onClick: () => voidInvoiceFor(inv, again) }, [icon('ban', 16), ' Void'])
        : null,
      inv.status === 'Draft' ? deleteBtn('invoices', inv) : null
    ],
    stats: statRow([
      stat('Total', money(inv.total || inv.amount)),
      stat('Paid', money(inv.amount_paid), Number(inv.amount_paid) > 0 ? 'ok' : null),
      stat('Balance due', money(inv.balance), Number(inv.balance) > 0 && inv.status !== 'Void' ? 'danger' : 'ok'),
      stat('Due date', date(inv.due_date), late ? 'danger' : null,
           late ? `${late} days overdue` : dueIn !== null ? (dueIn === 0 ? 'due today' : `in ${dueIn} days`) : null)
    ]),
    main,
    aside: [
      panel('Billed to', tenantCard(tenant)),
      panel('Invoice details', props([
        ['Invoice ID', copyable(id, { label: 'Invoice ID', mono: true })],
        ['Type', inv.type],
        ['Property', ref('properties', inv.property_id)],
        ['Unit', ref('units', inv.unit_id, { short: true })],
        ['Lease', inv.lease_id ? ref('leases', inv.lease_id, { text: inv.lease_id }) : null],
        ['Issue date', inv.issue_date ? date(inv.issue_date) : null],
        ['Due date', date(inv.due_date)],
        ['Period', period],
        ['Place of supply', inv.place_of_supply],
        ['Last reminded', inv.last_reminded ? date(inv.last_reminded) : null],
        ['Notes', inv.notes && inv.status !== 'Void' ? el('span', { class: 'prewrap', text: inv.notes }) : null]
      ]))
    ]
  });
}

// ── payment ─────────────────────────────────────────────────────────────────

export function paymentDetail(id) {
  return awaiting(() => store.detail('payments', id), (d) => (d.row ? paymentPage(d) : missing('payments')));
}

/** @param d the payment, the invoice it settles, and the tenant's other payments (store.detail) */
function paymentPage(d) {
  const p = d.row;
  const id = p.id;
  const inv = d.invoice;
  const tenant = store.byId('tenants', p.tenant_id);
  const lease = p.lease_id ? store.byId('leases', p.lease_id) : (inv?.lease_id ? store.byId('leases', inv.lease_id) : null);
  const deposit = store.isDepositPayment(p);
  const others = d.others;
  const again = () => refreshView();

  return detailPage({
    crumbs: [
      { label: 'Billing', href: '#/billing?tab=payments' },
      inv ? { label: inv.id, href: hrefFor('invoices', inv.id) } : null,
      { label: 'Payment ' + id }
    ].filter(Boolean),
    lead: avatar({ iconName: 'card', tone: 'ok' }),
    kind: deposit ? 'Deposit payment' : p.method === 'Deposit Adjustment' ? 'Deposit adjustment' : 'Payment received',
    title: money(p.amount),
    badges: [badge(p.method || 'Payment', 'info'), deposit ? badge('Deposit', 'muted') : null],
    subtitle: ['From ', ref('tenants', p.tenant_id), ' on ' + date(p.payment_date)],
    meta: [
      copyable(id, { label: 'Payment ID', mono: true }),
      p.reference ? ['Ref ', copyable(p.reference, { label: 'Reference', mono: true })] : null
    ],
    actions: [
      btn('Receipt', 'receipt', () => showReceipt(p), 'btn-primary'),
      managerBtn('Edit', 'edit', () => openEntityForm('payments', p, { onSaved: again })),
      deleteBtn('payments', p)
    ],
    main: [
      panel('Applied to', inv
        ? entityCard({
            entity: 'invoices', id: inv.id, lead: avatar({ iconName: 'receipt', size: 'md' }),
            title: 'Invoice ' + inv.id,
            sub: [inv.type, inv.period_start ? `${date(inv.period_start)} – ${date(inv.period_end)}` : 'due ' + date(inv.due_date)]
              .filter(Boolean).join(' · '),
            rows: [
              ['Invoice total', money(inv.total || inv.amount)],
              ['Paid to date', money(inv.amount_paid)],
              ['Balance now', el('span', { class: Number(inv.balance) > 0 ? 'neg' : 'pos', text: money(inv.balance) })],
              ['Status', badge(inv.status)]
            ]
          })
        : el('p', { class: 'muted', text: 'Received on account — not applied to a particular invoice.' })),
      el('div', { class: 'grid-2' }, [
        panel('Tenant', tenantCard(tenant)),
        lease ? panel('Lease', leaseCard(lease)) : panel('Property', el('p', {}, [ref('properties', p.property_id)]))
      ]),
      panel('Other payments from this tenant', recordList(others, paymentRow, { limit: 6, empty: 'No other payments.' }),
            { flush: true, count: d.othersCount })
    ],
    aside: panel('Payment details', props([
      ['Payment ID', copyable(id, { label: 'Payment ID', mono: true })],
      ['Amount', money(p.amount)],
      ['Date', date(p.payment_date)],
      ['Method', p.method],
      ['Reference', p.reference ? copyable(p.reference, { label: 'Reference', mono: true }) : null],
      ['Received by', p.received_by],
      ['Tenant', ref('tenants', p.tenant_id)],
      ['Property', ref('properties', p.property_id)],
      ['Invoice', p.invoice_id ? ref('invoices', p.invoice_id, { text: p.invoice_id }) : 'On account'],
      ['Lease', lease ? ref('leases', lease.id, { text: lease.id }) : null],
      ['Notes', p.notes ? el('span', { class: 'prewrap', text: p.notes }) : null],
      ['Recorded', p.created_at ? date(p.created_at) : null]
    ]))
  });
}

// ── maintenance, expenses, documents ────────────────────────────────────────

const ENTITY_ICON = { maintenance: 'wrench', expenses: 'wallet', documents: 'folder' };

/** @param expense the expense a finished ticket's cost was booked as, if any */
function maintenanceMain(m, expense) {
  const openDays = m.reported_date ? daysBetween(m.reported_date, m.completed_date || today()) : null;
  const tenant = m.tenant_id ? store.byId('tenants', m.tenant_id) : null;
  const unit = m.unit_id ? store.byId('units', m.unit_id) : null;
  return [
    panel('Issue', el('div', { class: 'stack' }, [
      m.description ? el('p', { class: 'prewrap', text: m.description }) : el('p', { class: 'muted', text: 'No description given.' }),
      facts([
        ['Category', m.category], ['Priority', badge(m.priority)], ['Status', badge(m.status)],
        ['Reported', date(m.reported_date)], ['Scheduled', m.scheduled_date ? date(m.scheduled_date) : null],
        ['Completed', m.completed_date ? date(m.completed_date) : null],
        openDays !== null ? [m.completed_date ? 'Took' : 'Open for', `${openDays} day${openDays === 1 ? '' : 's'}`] : null
      ])
    ])),
    el('div', { class: 'grid-2' }, [
      panel('Location', unit ? unitCard(unit) : el('p', {}, [ref('properties', m.property_id)])),
      panel('Reported by', tenant ? tenantCard(tenant) : el('p', { class: 'muted', text: 'Not reported by a tenant.' }))
    ]),
    panel('Vendor & cost', facts([
      ['Vendor', m.vendor_name || '—'],
      ['Phone', m.vendor_phone ? copyable(m.vendor_phone, { label: 'Vendor phone', href: telHref(m.vendor_phone) }) : null],
      ['Cost', Number(m.cost) ? money(m.cost) : '—']
    ])),
    expense ? panel('Booked as expense', recordList([expense], expenseRow), { flush: true }) : null
  ];
}

/** @param ticket the maintenance ticket this expense books the cost of, if any */
function expenseMain(e, ticket) {
  const lease = e.reference ? store.byId('leases', e.reference) : null;
  const receipt = safeUrl(e.receipt_url);
  return [
    panel('Expense', facts([
      ['Amount', money(e.amount)], ['Date', date(e.date)], ['Category', e.category], ['Paid via', e.payment_method],
      ['Vendor', e.vendor], ['Reference', e.reference ? copyable(e.reference, { label: 'Reference', mono: true }) : null]
    ]), { action: receipt ? el('a', { class: 'btn btn-ghost btn-sm', href: receipt, target: '_blank', rel: 'noopener noreferrer' },
                               ['Receipt ', icon('external', 13)]) : null }),
    el('div', { class: 'grid-2' }, [
      panel('Property', el('div', { class: 'stack' }, [
        el('p', {}, [ref('properties', e.property_id)]),
        e.unit_id ? el('p', { class: 'muted' }, ['Unit ', ref('units', e.unit_id, { short: true })]) : null
      ])),
      ticket ? panel('Maintenance ticket', recordList([ticket], ticketRow), { flush: true })
        : lease ? panel('Deposit refund for', recordList([lease], leaseRow), { flush: true }) : null
    ])
  ];
}

function documentMain(d) {
  const href = safeUrl(d.url);
  const target = DOC_ENTITY[d.entity_type];
  const expired = d.expiry_date && d.expiry_date < today();
  const left = d.expiry_date ? daysBetween(today(), d.expiry_date) : null;
  return [
    expired ? notice(`Expired on ${date(d.expiry_date)}.`, 'danger')
      : left !== null && left <= 60 ? notice(`Expires in ${left} day${left === 1 ? '' : 's'} (${date(d.expiry_date)}).`, 'warn') : null,
    panel('File', href
      ? el('div', { class: 'file-row' }, [
          avatar({ iconName: 'folder', size: 'md' }),
          el('div', { class: 'file-name' }, [el('strong', { text: d.title }), el('small', { class: 'muted', text: new URL(href).host })]),
          el('a', { class: 'btn btn-primary btn-sm', href, target: '_blank', rel: 'noopener noreferrer' }, ['Open ', icon('external', 13)]),
          copyable(href, { label: 'Link', display: 'Copy link', compact: true })
        ])
      : el('p', { class: 'muted', text: 'No valid link stored for this document.' })),
    panel('Linked to', target && d.entity_id
      ? el('p', {}, [d.entity_type + ' ', ref(target, d.entity_id)])
      : el('p', { class: 'muted', text: d.entity_type ? `${d.entity_type} ${d.entity_id || ''}` : 'Not linked to a record.' }))
  ];
}

/** The page for records that are simpler than a lease or an invoice. */
export function recordDetail(entity, id) {
  return awaiting(() => store.detail(entity, id), (d) => (d.row ? recordPage(entity, d) : missing(entity)));
}

function recordPage(entity, d) {
  const def = entities[entity];
  const row = d.row;
  const id = row.id;
  const again = () => refreshView();
  const title = row[def.labelKey] || id;
  const where = [row.property_id ? ref('properties', row.property_id) : null,
                 row.unit_id ? ref('units', row.unit_id, { short: true }) : null].filter(Boolean);
  const main = entity === 'maintenance' ? maintenanceMain(row, d.expense)
    : entity === 'expenses' ? expenseMain(row, d.ticket)
    : documentMain(row);

  return detailPage({
    crumbs: [{ label: def.title, href: '#/' + entity }, { label: id }],
    lead: avatar({ iconName: ENTITY_ICON[entity] || def.icon }),
    kind: entity === 'expenses' ? (row.category || 'Expense') : entity === 'documents' ? (row.category || 'Document') : def.singular,
    title: entity === 'expenses' ? money(row.amount) : title,
    badges: [row.status ? badge(row.status) : null, row.priority ? badge(row.priority) : null],
    subtitle: entity === 'expenses' ? [row.description || '', where.length ? ' · ' : '', ...where.flatMap((w, i) => i ? [' · ', w] : [w])]
      : where.length ? where.flatMap((w, i) => i ? [' · ', w] : [w]) : null,
    meta: [copyable(id, { label: def.singular + ' ID', mono: true })],
    actions: [
      entity === 'documents' && safeUrl(row.url) ? linkBtn('Open file', 'external', safeUrl(row.url)) : null,
      managerBtn('Edit', 'edit', () => openEntityForm(entity, row, { onSaved: again })),
      deleteBtn(entity, row)
    ],
    main,
    aside: panel(def.singular + ' details', schemaProps(entity, row))
  });
}
