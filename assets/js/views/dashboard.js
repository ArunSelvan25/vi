import { el, icon, money, date, badge, daysBetween, today } from '../ui.js';
import { store } from '../store.js';
import { navigate } from '../router.js';
import { barChart, donut, rankedBars } from '../components/charts.js';
import { openRenewLease } from './leases.js';
import { refreshView } from '../router.js';
import { ref, awaiting } from '../components/detail.js';
import { api } from '../api.js';
import { openGenerateRent } from './rentrun.js';

/** An API deployed before Generate rent: leave its panel out rather than show an error. */
const outdatedApi = (err) => (/Unknown action/.test(err.message) ? null : Promise.reject(err));

/** A month-over-month change chip, or null when there's nothing to compare. */
function delta(current, previous) {
  if (!previous) return null;
  const pct = Math.round(((current - previous) / Math.abs(previous)) * 100);
  if (!isFinite(pct) || pct === 0) return el('span', { class: 'delta delta-flat', text: 'no change' });
  const up = pct > 0;
  return el('span', { class: 'delta ' + (up ? 'delta-up' : 'delta-down') },
    [(up ? '↑' : '↓') + ' ' + Math.abs(pct) + '%']);
}

function kpi({ label, value, sub, tone, to, chip }) {
  return el('button', {
    class: 'kpi' + (tone ? ' kpi-' + tone : ''), type: 'button',
    onClick: to ? () => navigate(to) : null
  }, [
    el('span', { class: 'kpi-label', text: label }),
    el('strong', { class: 'kpi-value', text: value }),
    el('span', { class: 'kpi-sub' }, [chip || null, sub ? el('span', { text: sub }) : null])
  ]);
}

function panel(title, body, { action, count } = {}) {
  return el('section', { class: 'panel' }, [
    el('header', { class: 'panel-head' }, [
      el('h3', {}, [title, count !== undefined ? el('span', { class: 'panel-count', text: String(count) }) : null]),
      action || null
    ]),
    el('div', { class: 'panel-body' }, [body])
  ]);
}

/**
 * What rent is waiting to be billed this month, from Generate rent's own
 * rules — so a month nobody billed does not go unnoticed. Managers only.
 */
function rentToBill() {
  if (!store.can('manager')) return null;
  return awaiting(() => api('rentCandidates', {}).catch(outdatedApi), (res) => {
    if (!res) return el('span');
    const ready = res.leases.filter(c => c.state === 'ready');
    const backlog = res.leases.filter(c => c.periods.some(p => p.kind === 'backlog'));
    const noDay = res.leases.filter(c => c.state === 'missing_rent_day' || c.state === 'open_termination');
    const due = ready.reduce((s, c) => s + c.periods.filter(p => p.kind === 'current').reduce((t, p) => t + p.amount, 0), 0);
    const fees = res.leases.reduce((n, c) => n + c.late_fees.length, 0);
    // split leases whose payer moved out: rent waits for new shares
    const shares = res.leases.filter(c => c.periods.some(p => p.held));
    const items = [
      ready.length ? `${ready.length} lease${ready.length === 1 ? '' : 's'} to bill this month · ${money(due)} rent` : null,
      backlog.length ? `${backlog.length} lease${backlog.length === 1 ? ' has' : 's have'} older months never billed` : null,
      noDay.length ? `${noDay.length} lease${noDay.length === 1 ? ' needs' : 's need'} a rent day or end date before billing` : null,
      shares.length ? `${shares.length} split lease${shares.length === 1 ? ' needs' : 's need'} new shares — a payer moved out` : null,
      fees ? `${fees} late fee${fees === 1 ? '' : 's'} to decide on overdue invoices` : null
    ].filter(Boolean);
    const body = items.length
      ? el('div', { class: 'alert-list' }, items.map(text => el('div', { class: 'alert-item' }, [
          el('span', { class: 'alert-dot' }), el('span', { text })])))
      : el('p', { class: 'muted', text: 'All rent due this month is billed.' });
    return panel('Rent to bill', body, {
      count: ready.length || undefined,
      action: el('button', { class: 'btn ' + (items.length ? 'btn-primary' : 'btn-ghost') + ' btn-sm', type: 'button',
                             onClick: () => openGenerateRent() }, [icon('bolt', 14), ' Generate rent'])
    });
  }, { inline: true });
}

export function dashboardView() {
  const s = store.stats;
  // the lists and trend below, worked out by the server with each snapshot
  const d = store.dashboard;
  const wrap = el('div', { class: 'view' });

  // ── KPI row ─────────────────────────────────────────────────────────────
  // collected by this day last month, to compare this month with
  const trend = delta(s.collected_this_month, d.prev_collected || 0);

  const priorityAlerts = [];
  if (s.overdue > 0) {
    priorityAlerts.push({ label: 'Overdue', value: money(s.overdue, { compact: true }), tone: 'danger', link: 'billing?show=overdue' });
  }
  if (s.open_tickets > 0) {
    priorityAlerts.push({ label: 'Open tickets', value: String(s.open_tickets), tone: 'warn', link: 'maintenance' });
  }
  if (s.vacant_units > 0) {
    priorityAlerts.push({ label: 'Vacant units', value: String(s.vacant_units), tone: 'info', link: 'units' });
  }
  const summaryBadges = priorityAlerts.length
    ? priorityAlerts.map(item => el('span', { class: 'summary-pill ' + item.tone }, [
        item.label,
        el('strong', { text: item.value })
      ]))
    : [el('span', { class: 'summary-pill ok' }, ['Portfolio stable', el('strong', { text: 'All clear' })])];

  wrap.append(el('div', { class: 'summary-hero' }, [
    el('div', { class: 'summary-copy' }, [
      el('span', { class: 'eyebrow', text: 'Operations overview' }),
      el('h1', { text: 'Portfolio health at a glance' }),
      el('p', { class: 'muted', text: 'Today’s priorities, rent performance, and property health in one place.' })
    ]),
    el('div', { class: 'summary-badges' }, summaryBadges)
  ]));

  wrap.append(el('div', { class: 'kpi-row' }, [
    kpi({ label: 'Monthly rent roll', value: money(s.monthly_rent_roll, { compact: true }),
          sub: `${s.active_leases} active lease${s.active_leases === 1 ? '' : 's'}`, to: 'leases' }),
    kpi({ label: 'Collected this month', value: money(s.collected_this_month, { compact: true }),
          chip: trend,
          sub: trend ? 'vs this point last month' : `${money(s.expenses_this_month, { compact: true })} spent`,
          tone: 'ok', to: 'billing?show=month' }),
    kpi({ label: 'Outstanding', value: money(s.outstanding, { compact: true }),
          sub: s.overdue > 0 ? `${money(s.overdue, { compact: true })} overdue` : 'none overdue',
          tone: s.overdue > 0 ? 'danger' : null, to: 'billing?show=outstanding' }),
    kpi({ label: 'Occupancy', value: s.occupancy_rate + '%',
          sub: `${s.occupied_units} of ${s.units} units`, to: 'units' }),
    kpi({ label: 'Open tickets', value: String(s.open_tickets),
          sub: s.open_tickets ? 'needs attention' : 'all clear',
          tone: s.open_tickets > 0 ? 'warn' : null, to: 'maintenance' }),
    kpi({ label: 'Deposits held', value: money(s.deposits_held, { compact: true }),
          sub: 'refundable', to: 'leases' })
  ]));

  const rent = rentToBill();
  if (rent) wrap.append(rent);

  const quickActions = [
    { label: 'Add tenant', path: 'tenants', icon: 'users' },
    { label: 'Create invoice', path: 'billing', icon: 'receipt' },
    { label: 'Renew lease', path: 'leases', icon: 'file' },
    // a payment is taken against an invoice, so start from what is owed
    { label: 'Record payment', path: 'billing?show=outstanding', icon: 'card' }
  ];

  const alertList = [];
  if (s.overdue > 0) alertList.push('Overdue balances need follow-up');
  if (s.open_tickets > 0) alertList.push('Maintenance work is pending review');
  if (s.vacant_units > 0) alertList.push('Vacant units need more attention');
  if (!alertList.length) alertList.push('Nothing urgent this week');

  wrap.append(el('div', { class: 'priority-layout' }, [
    panel('Priority actions', el('div', { class: 'alert-list' }, alertList.map(item =>
      el('div', { class: 'alert-item' }, [
        el('span', { class: 'alert-dot' }),
        el('span', { text: item })
      ]))
    )),
    panel('Quick actions', el('div', { class: 'action-grid' }, quickActions.map(action =>
      el('button', {
        class: 'action-card',
        onClick: () => navigate(action.path)
      }, [
        el('span', { class: 'action-icon', text: action.label[0] }),
        el('span', { class: 'action-label', text: action.label })
      ])
    )))
  ]));

  // ── charts ──────────────────────────────────────────────────────────────
  const series = store.labelSeries(d.series);
  wrap.append(el('div', { class: 'grid-2' }, [
    panel('Cash flow · last 6 months', barChart(series)),
    panel('Occupancy', donut([
      { label: 'Occupied', value: s.occupied_units, color: 'var(--ok)' },
      { label: 'Vacant', value: s.vacant_units, color: 'var(--muted-2)' }
    ], { centerLabel: s.occupancy_rate + '%', centerSub: 'occupied' }))
  ]));

  // ── attention lists ─────────────────────────────────────────────────────
  const arrears = d.arrears || [];
  const arrearsBody = arrears.length
    ? rankedBars(arrears.map(a => ({
        label: store.label('tenants', a.tenant_id),
        value: a.balance,
        tone: daysBetween(a.oldest, today()) > 30 ? 'danger' : 'warn'
      })))
    : el('p', { class: 'muted', text: 'No outstanding balances. Nicely done.' });

  const expiring = store.expiringLeases(Number(store.settings.lease_expiry_alert_days || 45));
  const expiringBody = expiring.length
    ? el('ul', { class: 'list' }, expiring.slice(0, 8).map(l => {
        const days = daysBetween(today(), l.end_date);
        const open = () => store.can('manager')
          ? openRenewLease(l, { onDone: () => refreshView() })
          : navigate('leases/' + l.id);
        return el('li', { class: 'list-row clickable', onClick: open, title: store.can('manager') ? 'Renew this lease' : null }, [
          el('div', {}, [
            el('strong', {}, [ref('tenants', l.tenant_id)]),
            el('small', { class: 'muted' }, [' · ', ref('units', l.unit_id)])
          ]),
          el('span', { class: 'list-meta' }, [
            badge(days <= 0 ? 'today' : `in ${days} day${days === 1 ? '' : 's'}`,
                  days <= 14 ? 'danger' : days <= 30 ? 'warn' : 'info'),
            el('span', { text: date(l.end_date) })
          ])
        ]);
      }))
    : el('p', { class: 'muted', text: 'No leases expiring soon.' });

  // most urgent first; the server sends the first eight and how many are open
  const openTickets = d.tickets || [];
  const ticketBody = openTickets.length
    ? el('ul', { class: 'list' }, openTickets.slice(0, 8).map(m =>
        el('li', { class: 'list-row clickable', onClick: () => navigate('maintenance/' + m.id) }, [
          el('div', {}, [
            el('strong', { text: m.title }),
            el('small', { class: 'muted', text: ' · ' + store.label('properties', m.property_id) })
          ]),
          el('span', { class: 'list-meta' }, [badge(m.priority), badge(m.status)])
        ])))
    : el('p', { class: 'muted', text: 'No open maintenance tickets.' });

  const docs = d.documents || [];
  const docBody = docs.length
    ? el('ul', { class: 'list' }, docs.slice(0, 6).map(d => {
        const expired = d.expiry_date < today();
        return el('li', { class: 'list-row clickable', onClick: () => navigate('documents/' + d.id) }, [
          el('div', {}, [
            el('strong', { text: d.title }),
            el('small', { class: 'muted', text: ' · ' + (d.category || 'Document') })
          ]),
          el('span', { class: 'list-meta' }, [
            badge(expired ? 'Expired' : 'Expiring soon', expired ? 'danger' : 'warn'),
            el('span', { text: date(d.expiry_date) })
          ])
        ]);
      }))
    : el('p', { class: 'muted', text: 'Nothing expiring in the next 60 days.' });

  wrap.append(el('div', { class: 'grid-2' }, [
    panel('Rent arrears', arrearsBody, {
      count: arrears.length || undefined,
      action: el('button', { class: 'btn btn-ghost btn-sm', onClick: () => navigate('billing?show=outstanding') },
                 ['View invoices'])
    }),
    panel('Leases expiring', expiringBody, { count: expiring.length || undefined })
  ]));

  wrap.append(el('div', { class: 'grid-2' }, [
    panel('Maintenance queue', ticketBody, {
      count: d.open_tickets || undefined,
      action: el('button', { class: 'btn btn-ghost btn-sm', onClick: () => navigate('maintenance') },
                 ['All tickets'])
    }),
    panel('Documents expiring', docBody, { count: d.expiring_documents || undefined })
  ]));

  const vacant = store.units.filter(u => u.status === 'Vacant');
  if (vacant.length) {
    wrap.append(panel('Vacant units',
      el('div', { class: 'chip-row' }, vacant.slice(0, 24).map(u =>
        el('button', { class: 'chip', onClick: () => navigate('units/' + u.id) }, [
          store.label('units', u.id),
          el('small', { text: money(u.rent_amount, { compact: true }) })
        ]))),
      { count: vacant.length }));
  }

  return wrap;
}
