import { el, icon, money, date, badge, daysBetween, today, whatsappLink, isoDate, personAvatar } from '../ui.js';
import { store } from '../store.js';
import { config } from '../config.js';
import { navigate } from '../router.js';
import { rankedBars } from '../components/charts.js';
import { feature } from '../features.js';
import { openRenewLease, openRentIncrease, increaseMessage } from './leases.js';
import { balanceMessage, openInvoiceForm } from './invoices.js';
import { addExpense } from './adders.js';
import { refreshView } from '../router.js';
import { ref, awaiting } from '../components/detail.js';
import { api } from '../api.js';
import { openGenerateRent } from './rentrun.js';
import { openQuickView } from '../components/quickview.js';

/** An API deployed before Generate rent: leave its panel out rather than show an error. */
const outdatedApi = (err) => (/Unknown action/.test(err.message) ? null : Promise.reject(err));

function panel(title, body, { action, count, glyph, tone, cls } = {}) {
  return el('section', { class: 'panel' + (cls ? ' ' + cls : '') }, [
    el('header', { class: 'panel-head' }, [
      glyph ? el('span', { class: 'icon-tile t-' + (tone || 'muted'), 'aria-hidden': 'true' }, [icon(glyph, 17)]) : null,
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
      fees && feature('late_fees') ? `${fees} late fee${fees === 1 ? '' : 's'} to decide on overdue invoices` : null
    ].filter(Boolean);
    const body = items.length
      ? el('div', { class: 'alert-list' }, items.map(text => el('div', { class: 'alert-item' }, [
          el('span', { class: 'alert-dot' }), el('span', { text })])))
      : el('p', { class: 'muted', text: 'All rent due this month is billed.' });
    return panel('Rent to bill', body, {
      count: ready.length || undefined, glyph: 'bolt', tone: items.length ? 'accent' : 'muted', cls: 'att-card',
      action: el('button', { class: 'btn ' + (items.length ? 'btn-primary' : 'btn-ghost') + ' btn-sm', type: 'button',
                             onClick: () => openGenerateRent() }, [icon('bolt', 14), ' Generate rent'])
    });
  }, { inline: true });
}

const country = () => store.settings.whatsapp_country_code || '91';

/** A WhatsApp icon button that opens a chat with the message written, or null without a phone. */
function whatsappIcon(phone, text, title) {
  if (!phone) return null;
  return el('a', { class: 'icon-btn', href: whatsappLink(phone, text, country()), target: '_blank',
                   rel: 'noopener noreferrer', title, 'aria-label': title }, [icon('whatsapp', 16)]);
}

/**
 * Yearly increases to act on in the next 30 days: those waiting for a decision
 * (with Decide), and those approved and still to start (with a message for the
 * tenant). Nothing goes up unless it is approved.
 */
function rentIncreasesPanel() {
  const list = store.rentIncreases(30);
  if (!list.length) return null;
  const t = today();
  const rows = list.map(x => {
    const { lease } = x;
    const tenant = store.byId('tenants', lease.tenant_id);
    const pending = x.kind === 'pending';
    const days = daysBetween(t, x.anniversary);
    const when = pending
      ? badge(days <= 0 ? 'Not decided' : `in ${days} day${days === 1 ? '' : 's'}`, days <= 0 ? 'danger' : 'warn')
      : badge('Approved', 'ok');
    const action = pending
      ? (store.can('manager')
          ? el('button', { class: 'btn btn-ghost btn-sm', type: 'button',
                           onClick: () => openRentIncrease(lease, { onDone: () => refreshView() }) }, ['Decide'])
          : null)
      : whatsappIcon(tenant?.phone, increaseMessage(lease, x.rent, x.anniversary, x.current), 'Tell the tenant on WhatsApp');
    return el('li', { class: 'list-row' }, [
      el('div', {}, [
        el('strong', {}, [ref('tenants', lease.tenant_id)]),
        el('small', { class: 'muted' }, [' · ', ref('units', lease.unit_id)]),
        el('small', { class: 'block muted', text: pending
          ? `${money(x.current)} → ${money(x.rent)} suggested (${x.pct}%) from ${date(x.anniversary)}`
          : `${money(x.current)} → ${money(x.rent)} from ${date(x.anniversary)}` })
      ]),
      el('span', { class: 'list-meta' }, [when, action])
    ]);
  });
  const waiting = list.filter(x => x.kind === 'pending').length;
  return panel('Rent increases', el('ul', { class: 'list' }, rows), { count: waiting || undefined, glyph: 'trend', tone: 'info', cls: 'att-card' });
}


/** "Good evening, Asha!": who is signed in, by the time of day. */
function greeting() {
  const h = new Date().getHours();
  const part = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
  const name = (config.user?.name || '').split(' ')[0];
  return (name ? part + ', ' + name : part) + '!';
}

const plural = (n, w, many) => `${n} ${n === 1 ? w : (many || w + 's')}`;
const NS = 'http://www.w3.org/2000/svg';
function svg(tag, attrs = {}) {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
}

/** The report for this year so far, asked for once per visit and shared by the panels that use it. */
function yearReport() {
  let pending = null;
  const from = isoDate(new Date(new Date().getFullYear(), 0, 1));
  return () => (pending ||= store.report({ from, to: isoDate(), propertyId: '' })
    .catch((err) => { pending = null; throw err; }));
}

/** A small trend line, drawn from oldest to newest. */
function sparkline(values, tone) {
  const w = 120, h = 40, pad = 4;
  const v = values.length > 1 ? values : [0, ...(values.length ? values : [0])];
  const max = Math.max(...v), min = Math.min(...v, 0), span = max - min || 1;
  const pts = v.map((x, i) => [pad + (i / (v.length - 1)) * (w - pad * 2), h - pad - ((x - min) / span) * (h - pad * 2)]);
  const d = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
  const s = svg('svg', { viewBox: `0 0 ${w} ${h}`, class: 'spark spark-' + tone, 'aria-hidden': 'true' });
  s.append(svg('path', { d: d + ` L${w - pad} ${h} L${pad} ${h} Z`, class: 'spark-area' }),
           svg('path', { d, class: 'spark-line' }));
  const last = pts[pts.length - 1];
  s.append(svg('circle', { cx: last[0], cy: last[1], r: 3, class: 'spark-dot' }));
  return s;
}

/**
 * The band of bars along the foot of the hero: money collected each month
 * over the last six, eased into a wave. Decoration with the real shape.
 */
function heroWave(series) {
  const vals = (series || []).map(m => Number(m.income) || 0);
  const n = 96, w = 1200, h = 120;
  const s = svg('svg', { viewBox: `0 0 ${w} ${h}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  const max = Math.max(1, ...vals);
  const at = (t) => {
    if (vals.length < 2) return vals[0] || 0;
    const x = t * (vals.length - 1), i = Math.min(vals.length - 2, Math.floor(x)), f = x - i;
    const e = (1 - Math.cos(f * Math.PI)) / 2;
    return vals[i] * (1 - e) + vals[i + 1] * e;
  };
  const step = w / n, bw = step * .56;
  for (let i = 0; i < n; i++) {
    const v = at(i / (n - 1)) / max;
    const bh = 18 + v * (h - 30);
    s.append(svg('rect', { x: (i * step + (step - bw) / 2).toFixed(1), y: (h - bh).toFixed(1), width: bw.toFixed(1),
                           height: bh.toFixed(1), rx: (bw / 2).toFixed(1), style: `animation-delay:${(i * 6)}ms` }));
  }
  return el('div', { class: 'hero-wave' }, [s]);
}

/** One figure at the side of the hero. */
function heroStat({ glyph, tone, value, label, sub, to, right }) {
  return el('button', { type: 'button', class: 'kpi hero-stat' + (right ? ' is-right' : ''), onClick: () => navigate(to) }, [
    el('span', { class: 'icon-tile t-' + tone, 'aria-hidden': 'true' }, [icon(glyph, 17)]),
    el('span', { class: 'hero-stat-text' }, [
      el('strong', { class: 'kpi-value', text: value }),
      el('small', {}, [el('span', { class: 'kpi-label', text: label }), sub ? ' · ' + sub : ''])
    ])
  ]);
}

/** The hero: the rent roll in large type, four figures around it, the months' collections beneath. */
function hero(s, d) {
  const increases = store.rentIncreases(30).filter(x => x.kind === 'pending');
  const views = {
    roll: { label: 'Monthly rent roll', value: s.monthly_rent_roll,
            sub: increases.length ? [el('b', { class: 'up', text: `+${increases[0].pct}%` }), ` yearly increase${increases.length > 1 ? 's' : ''} waiting for approval`]
                                  : [`${plural(s.active_leases, 'active lease')}`] },
    collected: { label: 'Collected this month', value: s.collected_this_month,
                 sub: [`${money(s.expenses_this_month)} spent this month`] },
    outstanding: { label: 'Outstanding', value: s.outstanding,
                   sub: [s.overdue > 0 ? `${money(s.overdue)} of it overdue` : 'none of it overdue'] }
  };
  const label = el('span', { class: 'hero-label kpi-label' });
  const num = el('div', { class: 'hero-num kpi-value' });
  const sub = el('span', { class: 'hero-sub' });
  const tabs = el('div', { class: 'tabs hero-tabs', role: 'tablist', 'aria-label': 'Figure' });
  const show = (key) => {
    const v = views[key];
    label.textContent = v.label;
    num.textContent = money(v.value);
    sub.textContent = '';
    sub.append(...v.sub);
    for (const b of tabs.children) b.setAttribute('aria-selected', String(b.dataset.key === key));
  };
  for (const [key, text] of [['roll', 'Rent roll'], ['collected', 'Collected'], ['outstanding', 'Outstanding']]) {
    tabs.append(el('button', { type: 'button', class: 'tab', role: 'tab', dataset: { key }, onClick: () => show(key) }, [text]));
  }
  show('roll');
  return el('section', { class: 'hero kpi-row' }, [
    el('div', { class: 'hero-side' }, [
      heroStat({ glyph: 'wallet', tone: 'ok', value: money(s.collected_this_month), label: 'Collected this month', to: 'billing?show=month' }),
      heroStat({ glyph: 'alert', tone: s.overdue > 0 ? 'danger' : 'warn', value: money(s.outstanding), label: 'Outstanding',
                 sub: s.overdue > 0 ? `${money(s.overdue)} overdue` : 'none overdue',
                 to: s.overdue > 0 ? 'billing?show=overdue' : 'billing?show=outstanding' })
    ]),
    el('div', { class: 'kpi hero-center' }, [tabs, label, num, sub]),
    el('div', { class: 'hero-side right' }, [
      heroStat({ glyph: 'shield', tone: 'info', value: money(s.deposits_held), label: 'Deposits held', to: 'leases', right: true }),
      heroStat({ glyph: 'building', tone: 'muted', value: s.occupancy_rate + '%', label: 'Occupancy',
                 sub: `${s.occupied_units} of ${s.units} units`, to: 'units', right: true })
    ]),
    heroWave(d.series)
  ]);
}

/** What is waiting, one chip each, under the greeting. */
function nudges(s) {
  const increases = store.rentIncreases(30).filter(x => x.kind === 'pending').length;
  const ending = store.expiringLeases(30);
  const chip = (tone, text, to) => el('button', { type: 'button', class: 'nudge', onClick: () => navigate(to) },
                                      [el('i', { class: 'dot-' + tone }), text]);
  const list = [
    s.overdue > 0 ? chip('danger', `${plural(s.overdue_count || 1, 'overdue invoice')} · ${money(s.overdue)}`, 'billing?show=overdue') : null,
    s.outstanding > 0 ? chip('warn', `${money(s.outstanding)} to collect`, 'billing?show=outstanding') : null,
    increases ? chip('info', `${plural(increases, 'rent increase')} to decide`, 'leases') : null,
    ending.length ? chip('ok', ending.length === 1
      ? `1 lease ends in ${Math.max(0, daysBetween(today(), ending[0].end_date))} days` : `${ending.length} leases end within 30 days`, 'leases') : null
  ].filter(Boolean);
  return list.length ? el('div', { class: 'nudges' }, list) : null;
}

/** Four figures for the year so far, each with its monthly line. */
function trendCards(s, loadReport) {
  const ending = store.expiringLeases(30).length;
  const leases = el('div', { class: 'trend-card' }, [
    el('div', { class: 'tc-head' }, [el('span', { class: 'icon-tile t-muted', 'aria-hidden': 'true' }, [icon('file', 17)])]),
    el('strong', { class: 'tr-value', text: String(s.active_leases) }),
    el('span', { class: 'tr-label', text: 'Active leases' }),
    el('span', { class: 'tr-foot' + (ending ? ' is-danger' : ''), text: ending ? `${ending} expiring in 30 days` : `${s.occupied_units} of ${s.units} units let` })
  ]);
  const card = (glyph, tone, values, value, label, foot, footCls) => el('div', { class: 'trend-card' }, [
    el('div', { class: 'tc-head' }, [el('span', { class: 'icon-tile t-' + tone, 'aria-hidden': 'true' }, [icon(glyph, 17)]), sparkline(values, tone)]),
    el('strong', { class: 'tr-value', text: value }),
    el('span', { class: 'tr-label', text: label }),
    el('span', { class: 'tr-foot' + (footCls ? ' ' + footCls : ''), text: foot })
  ]);
  return awaiting(loadReport, (rep) => {
    const months = (rep.series || []).filter(m => m.key >= String(new Date().getFullYear()));
    const pick = (k) => months.map(m => Number(m[k]) || 0);
    const net = rep.income - rep.opex;
    const rate = rep.billed ? Math.round(rep.collected_on_billed / rep.billed * 1000) / 10 : null;
    return el('div', { class: 'trend-row' }, [
      card('wallet', 'ok', pick('income'), money(rep.income), 'Collected this year', rate === null ? 'nothing billed yet this year' : `${rate}% of billed rent`),
      card('receipt', 'warn', pick('expense'), money(rep.opex), 'Operating expenses',
           rep.categories.length ? `across ${plural(rep.categories.length, 'category', 'categories')} this year` : 'none this year'),
      card('trend', net >= 0 ? 'accent' : 'danger', months.map(m => (Number(m.income) || 0) - (Number(m.expense) || 0)), money(net),
           'Net operating income', 'After expenses, this year', net >= 0 ? 'is-ok' : 'is-danger'),
      leases
    ]);
  }, { inline: true });
}

/** Money in and out by month, stacked: what came in under what went out. */
function cashFlow(series) {
  const months = store.labelSeries(series || []);
  const max = Math.max(1, ...months.map(m => (Number(m.income) || 0) + (Number(m.expense) || 0)));
  const body = months.length ? el('div', { class: 'cf' }, months.map((m, i) => {
    const inc = Number(m.income) || 0, exp = Number(m.expense) || 0;
    return el('div', { class: 'cf-col', title: `${m.label}: ${money(inc)} in · ${money(exp)} out`, style: `--i:${i}` }, [
      el('div', { class: 'cf-stack' }, [
        exp ? el('span', { class: 'cf-exp', style: `height:${Math.max(6, exp / max * 100)}%` }) : null,
        el('span', { class: 'cf-inc' + (inc ? '' : ' is-empty'), style: `height:${inc ? Math.max(6, inc / max * 100) : 3}%` })
      ]),
      el('small', { text: m.label })
    ]);
  })) : el('p', { class: 'muted', text: 'No money in or out yet.' });
  return panel('Cash flow', el('div', {}, [
    el('div', { class: 'legend' }, [el('span', {}, [el('i', { class: 'lg-inc-mint' }), 'Collected']), el('span', {}, [el('i', { class: 'lg-exp-yellow' }), 'Expenses'])]),
    body
  ]), { action: el('a', { class: 'go', href: '#/reports', title: 'Reports', 'aria-label': 'Open reports' }, [icon('arrow', 15)]) });
}

/** The dark money card: collected this month, and the three things you do with money. */
function rentAccount(s) {
  const manager = store.can('manager');
  const act = (glyph, text, onClick) => el('button', { type: 'button', class: 'ra-btn', onClick }, [icon(glyph, 17), el('span', { text })]);
  return el('section', { class: 'rent-account' }, [
    el('div', { class: 'ra-top' }, [el('span', { text: 'Rent account' }), el('b', { text: 'VI' })]),
    el('span', { class: 'ra-sub', text: 'Collected this month' }),
    el('div', { class: 'ra-amount num', text: money(s.collected_this_month) }),
    el('span', { class: 'ra-sub', text: `${money(s.expenses_this_month)} spent · ${money(s.outstanding)} still to collect` }),
    manager ? el('div', { class: 'ra-acts' }, [
      act('card', 'Record payment', () => navigate('billing?show=outstanding')),
      act('receipt', 'New invoice', () => openInvoiceForm(null, { onSaved: () => refreshView() })),
      act('plus', 'Add expense', () => addExpense())
    ]) : null
  ]);
}

/** Expense categories as bubbles sized by their share of the year's spending. */
function topExpenses(loadReport) {
  return awaiting(loadReport, (rep) => {
    const cats = [...rep.categories].sort((a, b) => b.value - a.value).slice(0, 5);
    const total = rep.categories.reduce((t, c) => t + c.value, 0);
    const SPOTS = [[28, 52], [64, 28], [60, 74], [88, 46], [36, 88]];
    const TONES = ['mint', 'yellow', 'pink', 'sky', 'lav'];
    const big = cats[0]?.value || 1;
    const body = cats.length ? el('div', { class: 'bubbles' }, cats.map((c, i) => {
      const size = Math.max(58, Math.round(150 * Math.sqrt(c.value / big)));
      const pct = Math.round(c.value / total * 100);
      return el('div', { class: 'bubble b-' + TONES[i], title: `${c.label}: ${money(c.value)}`,
                         style: `width:${size}px;height:${size}px;left:${SPOTS[i][0]}%;top:${SPOTS[i][1]}%;--i:${i}` }, [
        el('b', { text: pct + '%', style: `font-size:${Math.max(14, Math.round(size / 5))}px` }),
        el('small', { text: c.label })
      ]);
    })) : el('p', { class: 'muted', text: 'No expenses this year.' });
    return panel('Top expenses', body, {
      action: el('a', { class: 'go', href: '#/expenses', title: 'Expenses', 'aria-label': 'Open expenses' }, [icon('arrow', 15)])
    });
  }, { inline: true });
}

/** How much of the rent billed this year has come in. */
function collectionRate(loadReport) {
  return awaiting(loadReport, (rep) => {
    if (!rep.billed) return panel('Collection rate', el('p', { class: 'muted', text: 'Nothing billed yet this year.' }));
    const rate = Math.round(rep.collected_on_billed / rep.billed * 1000) / 10;
    const owed = Math.max(0, rep.billed - rep.collected_on_billed);
    const tone = rate >= 90 ? 'ok' : rate >= 70 ? 'warn' : 'danger';
    return panel('Collection rate', el('div', { class: 'cr' }, [
      el('div', { class: 'cr-big' }, [el('strong', { text: rate + '%' }), el('span', { class: 'muted', text: 'of rent billed this year is collected' })]),
      el('div', { class: 'cr-bar', 'aria-hidden': 'true' }, [
        el('span', { class: 'cr-ok', style: `flex:${rep.collected_on_billed}` }),
        owed ? el('span', { class: 'cr-owed', style: `flex:${owed}` }) : null
      ]),
      el('div', { class: 'legend' }, [
        el('span', {}, [el('i', { class: 'lg-ok' }), `Collected ${money(rep.collected_on_billed)}`]),
        owed ? el('span', {}, [el('i', { class: 'lg-danger' }), `Still owed ${money(owed)}`]) : null
      ]),
      el('p', { class: 'muted cr-note', text: `${money(rep.billed)} billed on invoices due this year` })
    ]), { action: badge(tone === 'ok' ? 'On track' : tone === 'warn' ? 'Watch' : 'Needs attention', tone) });
  }, { inline: true });
}

/** The latest payments and expenses together, newest first. */
/** Enter or Space on a focused activity row opens it, as a click does */
const actKey = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.currentTarget.click(); } };

function recentActivity() {
  const load = () => Promise.all([
    store.page('payments', { sort: 'payment_date', dir: 'desc', pageSize: 5 }),
    store.page('expenses', { sort: 'date', dir: 'desc', pageSize: 5 })
  ]);
  return awaiting(load, ([pay, exp]) => {
    const rows = [
      ...pay.rows.map(p => ({ when: p.payment_date, seq: p.id, kind: 'in', p })),
      ...exp.rows.map(e => ({ when: e.date, seq: e.id, kind: 'out', e }))
    ].sort((a, b) => String(b.when).localeCompare(String(a.when)) || String(b.seq).localeCompare(String(a.seq))).slice(0, 5);
    const body = rows.length ? el('ul', { class: 'activity' }, rows.map(r => r.kind === 'in'
      ? el('li', { class: 'act-row', title: 'Quick view', tabindex: 0, role: 'button', onClick: (e) => openQuickView('payments', r.p, e.currentTarget), onKeydown: actKey }, [
          el('span', { class: 'icon-tile t-ok', 'aria-hidden': 'true' }, [icon('card', 16)]),
          el('div', { class: 'act-main' }, [el('strong', { text: r.p.tenant_id ? store.label('tenants', r.p.tenant_id) : 'Payment' }),
                                            el('small', { text: [date(r.p.payment_date), r.p.method].filter(Boolean).join(' · ') })]),
          el('b', { class: 'num act-in', text: '+' + money(r.p.amount) })
        ])
      : el('li', { class: 'act-row', title: 'Quick view', tabindex: 0, role: 'button', onClick: (e) => openQuickView('expenses', r.e, e.currentTarget), onKeydown: actKey }, [
          el('span', { class: 'icon-tile t-warn', 'aria-hidden': 'true' }, [icon('receipt', 16)]),
          el('div', { class: 'act-main' }, [el('strong', { text: r.e.description || r.e.category || 'Expense' }),
                                            el('small', { text: [date(r.e.date), store.label('properties', r.e.property_id)].filter(Boolean).join(' · ') })]),
          el('b', { class: 'num act-out', text: '−' + money(r.e.amount) })
        ]))) : el('p', { class: 'muted', text: 'No payments or expenses yet.' });
    return panel('Recent activity', body, {
      action: el('a', { class: 'go', href: '#/billing?tab=payments', title: 'Payments', 'aria-label': 'Open payments' }, [icon('arrow', 15)])
    });
  }, { inline: true });
}

export function dashboardView() {
  const s = store.stats;
  // the lists and trend below, worked out by the server with each snapshot
  const d = store.dashboard;
  const loadReport = yearReport();
  const wrap = el('div', { class: 'view dash-view' });
  const now = new Date();

  wrap.append(el('div', { class: 'view-head' }, [
    el('div', {}, [
      el('h1', { text: greeting() }),
      el('p', { class: 'muted view-greeting', text: now.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) +
                                                    ' · here is how your portfolio is doing' })
    ]),
    store.can('manager') ? el('div', { class: 'head-actions' }, [
      el('button', { class: 'btn btn-primary', type: 'button', onClick: () => openGenerateRent() }, [icon('bolt', 16), ' Generate rent'])
    ]) : null
  ]));
  const chips = nudges(s);
  if (chips) wrap.append(chips);

  // ── the hero: five figures, each said once ──────────────────────────────
  wrap.append(hero(s, d));
  wrap.append(trendCards(s, loadReport));

  // ── attention lists ─────────────────────────────────────────────────────
  const arrears = d.arrears || [];
  // each name opens the tenant; the button sends them their balance on WhatsApp
  const arrearsBody = arrears.length
    ? el('div', {}, [
        el('div', { class: 'who-line' }, arrears.slice(0, 6).map(a => el('a', {
          href: '#/tenants/' + encodeURIComponent(a.tenant_id), title: store.label('tenants', a.tenant_id), class: 'who-av'
        }, [personAvatar(store.label('tenants', a.tenant_id))]))),
        rankedBars(arrears.map(a => {
          const tenant = store.byId('tenants', a.tenant_id);
          return {
            label: store.label('tenants', a.tenant_id),
            href: '#/tenants/' + encodeURIComponent(a.tenant_id),
            value: a.balance,
            tone: daysBetween(a.oldest, today()) > 30 ? 'danger' : 'warn',
            action: tenant ? whatsappIcon(tenant.phone, balanceMessage(tenant, a.balance, a.oldest), 'Remind on WhatsApp') : null
          };
        }))
      ])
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

  wrap.append(el('div', { class: 'dash-grid' }, [
    el('div', { class: 'dash-col' }, [cashFlow(d.series), rentAccount(s)]),
    el('div', { class: 'dash-col' }, [
      panel('Rent arrears', arrearsBody, {
        count: arrears.length || undefined,
        action: el('button', { class: 'btn btn-ghost btn-sm', onClick: () => navigate('billing?show=outstanding') },
                   ['View invoices'])
      }),
      topExpenses(loadReport)
    ]),
    el('div', { class: 'dash-col' }, [recentActivity(), collectionRate(loadReport)])
  ]));

  // the things to act on, one card each; tickets, documents and vacant units
  // only take up room when there is something in them
  const vacant = store.units.filter(u => u.status === 'Vacant');
  const extra = [
    rentToBill(),
    panel('Leases expiring', expiringBody, { count: expiring.length || undefined, glyph: 'clock', tone: 'warn', cls: 'att-card' }),
    rentIncreasesPanel(),
    feature('maintenance') && openTickets.length
      ? panel('Maintenance queue', ticketBody, {
          count: d.open_tickets || undefined, glyph: 'wrench', tone: 'muted', cls: 'att-card',
          action: el('button', { class: 'btn btn-ghost btn-sm', onClick: () => navigate('maintenance') },
                     ['All tickets'])
        })
      : null,
    feature('documents') && docs.length
      ? panel('Documents expiring', docBody, { count: d.expiring_documents || undefined, glyph: 'shield', tone: 'danger', cls: 'att-card' })
      : null,
    vacant.length
      ? panel('Vacant units',
          el('div', { class: 'chip-row' }, vacant.slice(0, 24).map(u =>
            el('button', { class: 'chip', onClick: () => navigate('units/' + u.id) }, [
              store.label('units', u.id),
              el('small', { text: money(u.rent_amount, { compact: true }) })
            ]))),
          { count: vacant.length, glyph: 'key', tone: 'ok', cls: 'att-card' })
      : null
  ].filter(Boolean);
  wrap.append(el('div', { class: 'att-grid' }, extra));

  return wrap;
}
