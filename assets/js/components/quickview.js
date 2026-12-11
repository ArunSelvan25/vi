import { el, icon, money, date, badge, daysBetween, today, personAvatar, whatsappLink } from '../ui.js';
import { store } from '../store.js';
import { entities, rentDayLabel } from '../schema.js';
import { navigate, refreshView } from '../router.js';
import { openEntityForm } from './form.js';
import { hrefFor, fieldValue, copyable } from './detail.js';
import { coverOf } from './cards.js';

/**
 * Quick view: the important details of a record in a drawer from the right
 * (a sheet from the bottom on a phone), as in the approved sample — without
 * leaving the list. Display only: every button opens the same form, dialog
 * or page the app already has.
 */

export const QUICK_ENTITIES = new Set(['properties', 'units', 'tenants', 'leases', 'invoices',
                                       'payments', 'expenses', 'maintenance', 'documents']);

let current = null;

function close({ instant = false } = {}) {
  if (!current) return;
  const { scrim, drawer, opener, onKey } = current;
  current = null;
  document.removeEventListener('keydown', onKey);
  window.removeEventListener('hashchange', onHash);
  document.body.classList.remove('qv-open-body');
  if (instant) { scrim.remove(); drawer.remove(); }
  else {
    scrim.classList.add('closing'); drawer.classList.add('closing');
    setTimeout(() => { scrim.remove(); drawer.remove(); }, 260);
  }
  if (opener && opener.isConnected) opener.focus({ preventScroll: true });
}
const onHash = () => close({ instant: true });
export const closeQuickView = close;

/** The drawer frame: a head, a scrolling body and the buttons along the foot. */
function frame({ label, head, headClass = '', body, foot }) {
  const closeBtn = el('button', { class: 'go qv-close', type: 'button', title: 'Close · Esc', 'aria-label': 'Close', onClick: () => close() },
                      [icon('close', 15)]);
  const drawer = el('aside', { class: 'qv drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': label }, [
    el('div', { class: 'dr-head ' + headClass }, [...[].concat(head).filter(Boolean)]),
    el('div', { class: 'dr-body' }, [].concat(body).filter(Boolean)),
    foot && foot.filter(Boolean).length ? el('div', { class: 'dr-foot' }, foot.filter(Boolean)) : null
  ]);
  return { drawer, closeBtn };
}

function show(built, opener) {
  close({ instant: true });
  // any open popover or dialog underneath stays; only another quick view is replaced
  const scrim = el('div', { class: 'qv-scrim', onClick: () => close() });
  const onKey = (e) => {
    // a dialog opened from the drawer (Edit, Record payment) owns Escape
    if (e.key === 'Escape' && !document.querySelector('.backdrop')) { e.preventDefault(); close(); }
  };
  document.body.append(scrim, built.drawer);
  document.body.classList.add('qv-open-body');
  document.addEventListener('keydown', onKey);
  window.addEventListener('hashchange', onHash);
  current = { scrim, drawer: built.drawer, opener, onKey };
  built.closeBtn.focus({ preventScroll: true });
}

// ── small pieces ────────────────────────────────────────────────────────────

/** append, skipping empty parts (Element.append would print "null") */
const fill = (node, ...kids) => node.append(...kids.filter(k => k != null && k !== false));
const top = (chip, closeBtn) => el('div', { class: 'dr-top' }, [chip || el('span'), closeBtn]);
const section = (title, ...children) => el('div', { class: 'qv-sec' }, [el('div', { class: 'sec-title', text: title }), ...children.filter(Boolean)]);
const lines = (rows, total) => el('div', { class: 'lines' }, [
  ...rows.filter(r => r && r[1] !== null && r[1] !== undefined && r[1] !== '').map(([k, v, cls]) =>
    el('div', { class: 'line' }, [el('span', { text: k }), el('b', { class: cls || '' }, [v instanceof Node ? v : String(v)])])),
  total ? el('div', { class: 'line total' }, [el('span', { text: total[0] }), el('span', { class: 'num ' + (total[2] || '') }, [String(total[1])])]) : null
]);
const btn = (label, glyph, onClick, primary) => el('button', { class: 'btn' + (primary ? ' btn-primary' : ''), type: 'button', onClick },
                                                    [glyph ? icon(glyph, 16) : null, label]);
const openBtn = (entity, id, label) => el('button', { class: 'btn btn-primary', type: 'button', onClick: () => { close({ instant: true }); navigate(entity + '/' + encodeURIComponent(id)); } },
                                         [label, icon('arrow', 15)]);
const editBtn = (entity, row) => store.can('manager')
  ? btn('Edit', 'edit', () => openEntityForm(entity, row, { onSaved: () => { close({ instant: true }); refreshView(); } })) : null;
const contactGo = (href, glyph, title) => href
  ? el('a', { class: 'go', href, title, 'aria-label': title, target: /^https?:/.test(href) ? '_blank' : null,
              rel: /^https?:/.test(href) ? 'noopener noreferrer' : null }, [icon(glyph, 15)])
  : null;
const wa = (phone, text = '') => (phone ? whatsappLink(phone, text, store.settings.whatsapp_country_code || '91') : '');
const tel = (phone) => (phone ? 'tel:' + String(phone).replace(/[^\d+]/g, '') : '');
const loading = () => el('div', { class: 'loading qv-loading' }, [el('div', { class: 'spinner' }), el('span', { text: 'Loading…' })]);

/** Fill a placeholder once the server's summary arrives. */
function later(load, render) {
  const host = el('div', { class: 'qv-later' }, [loading()]);
  Promise.resolve().then(load).then((d) => { host.replaceWith(render(d)); })
    .catch((err) => { host.textContent = ''; host.append(el('p', { class: 'form-error', text: 'Could not load this: ' + err.message })); });
  return host;
}

function termTrack(lease) {
  if (!lease.start_date || !lease.end_date) return null;
  const total = Math.max(1, daysBetween(lease.start_date, lease.end_date));
  const left = daysBetween(today(), lease.end_date);
  const pct = Math.min(100, Math.max(0, Math.round((total - Math.max(left, 0)) / total * 100)));
  const soon = left <= 60 && left >= 0;
  return el('div', { class: 'qv-term' }, [
    el('div', { class: 'term-dates' }, [el('span', { text: date(lease.start_date) }),
      el('span', { class: soon ? 'warn-t' : '', text: left >= 0 ? `${left} day${left === 1 ? '' : 's'} left` : 'Ended' }),
      el('span', { text: date(lease.end_date) })]),
    el('div', { class: 'track' }, [el('span', { class: soon ? 'is-warn' : '', style: `width:${pct}%` })])
  ]);
}

// ── tenant ──────────────────────────────────────────────────────────────────

function tenantView(t) {
  const home = store.homeOf(t.id);
  const lease = home?.lease || null;
  const owed = store.owedBy('tenants', t.id);
  const arrears = (store.dashboard?.arrears || []).find(a => a.tenant_id === t.id);
  const overdue = owed > 0 && arrears && arrears.oldest < today();
  const primary = lease && home.role !== 'Primary' ? store.label('tenants', lease.tenant_id) : '';
  const chip = owed > 0 ? badge(overdue ? 'Overdue' : 'Balance due', overdue ? 'danger' : 'warn')
             : primary ? badge('Not billed', 'muted') : badge(t.status);
  const { drawer, closeBtn } = frame({
    label: 'Quick view · ' + t.full_name,
    head: [],
    body: [
      section('Home', lease ? el('button', { type: 'button', class: 'qv-home', onClick: () => { close({ instant: true }); navigate('leases/' + encodeURIComponent(lease.id)); } }, [
        el('span', { class: 'lc-unit ' + coverOf(lease.property_id), text: store.byId('units', lease.unit_id)?.unit_number || '' }),
        el('span', { class: 'qv-home-main' }, [el('strong', { text: store.label('properties', lease.property_id) }),
          el('small', {}, [home.role === 'Primary' ? 'Primary tenant' : `${home.role || 'Co-tenant'} · with ${primary}`, ' · ', el('span', { class: 'mono', text: lease.id })])]),
        icon('arrow', 15)
      ]) : el('p', { class: 'muted', text: 'Not living in a unit now.' }), lease ? termTrack(lease) : null),
      section('Money', primary
        ? lines([['Rent', `Billed to ${primary}`], ['Balance', owed > 0 ? money(owed) : '—', owed > 0 ? 'neg' : '']])
        : lines([
            lease ? ['Rent', money(store.currentRent(lease)) + ' / month', 'num'] : null,
            lease ? ['Deposit held', money(store.depositLedger(lease).held), 'num'] : null
          ], ['Balance due', money(owed), owed > 0 ? 'neg' : '']),
        owed > 0 && arrears ? el('small', { class: 'muted qv-note', text: overdue ? `Oldest unpaid was due ${date(arrears.oldest)} · ${daysBetween(arrears.oldest, today())} days ago` : `Due ${date(arrears.oldest)}` }) : null),
      section('Contact & ID', lines([
        ['Phone', t.phone, 'mono'], ['Alternate phone', t.alt_phone, 'mono'],
        ['Email', t.email || el('span', { class: 'muted', text: 'Not added' })],
        t.id_type ? [t.id_type, t.id_number || '—', 'mono'] : null,
        t.emergency_name || t.emergency_phone ? ['Emergency contact', [t.emergency_name, t.emergency_phone].filter(Boolean).join(' · ')] : null,
        lease ? ['Tenant since', date(lease.start_date)] : null
      ]))
    ],
    foot: [
      editBtn('tenants', t),
      owed > 0 && t.phone ? el('a', { class: 'btn', href: wa(t.phone, `Hello ${t.full_name}, a gentle reminder: ${money(owed)} is outstanding with us. Thank you.`), target: '_blank', rel: 'noopener noreferrer' }, [icon('whatsapp', 16), 'Remind']) : null,
      openBtn('tenants', t.id, 'Open tenant')
    ]
  });
  fill(drawer.querySelector('.dr-head'),
    top(chip, closeBtn),
    el('div', { class: 'tq-head' }, [personAvatar(t.full_name, 'lg'), el('div', {}, [
      el('div', { class: 'tq-name', text: t.full_name }),
      el('div', { class: 'muted', text: [t.occupation, t.id].filter(Boolean).join(' · ') })])]),
    el('div', { class: 'tq-actions' }, [
      quickAct(tel(t.phone), 'phone', 'Call'), quickAct(wa(t.phone), 'whatsapp', 'WhatsApp'),
      quickAct(t.email ? 'mailto:' + t.email : '', 'mail', 'Email')
    ])
  );
  return { drawer, closeBtn };
}
function quickAct(href, glyph, label) {
  return href
    ? el('a', { class: 'tq-act', href, target: /^https?:/.test(href) ? '_blank' : null, rel: /^https?:/.test(href) ? 'noopener noreferrer' : null }, [icon(glyph, 18), label])
    : el('span', { class: 'tq-act is-off', title: `No ${label === 'Email' ? 'email' : 'phone'} on file` }, [icon(glyph, 18), label]);
}

// ── property ────────────────────────────────────────────────────────────────

function propertyView(p) {
  const units = store.unitsOfProperty(p.id);
  const leases = units.map(u => store.activeLeaseForUnit(u.id));
  const let_ = leases.filter(Boolean).length;
  const roll = leases.reduce((s, l) => s + (l ? Number(store.currentRent(l)) || 0 : 0), 0);
  const owed = store.owedBy('properties', p.id);
  const value = Number(p.current_value) || 0, paid = Number(p.purchase_price) || 0;
  const growth = value && paid ? Math.round((value - paid) / paid * 1000) / 10 : null;
  const house = /villa|house|bungalow|independent/i.test(p.type || '');
  const { drawer, closeBtn } = frame({
    label: 'Quick view · ' + p.name,
    headClass: 'pq-head ' + coverOf(p.id),
    head: [],
    body: [
      section('Units', ...(units.length ? units.map(u => {
        const l = store.activeLeaseForUnit(u.id);
        const due = store.owedBy('units', u.id);
        const left = l?.end_date ? daysBetween(today(), l.end_date) : null;
        const name = l ? store.label('tenants', l.tenant_id) : '';
        const more = l ? store.currentOccupants(l).length : 0;
        return el('button', { type: 'button', class: 'pq-unit', onClick: () => { close({ instant: true }); navigate('units/' + encodeURIComponent(u.id)); } }, [
          el('div', { class: 'pq-unit-top' }, [
            el('span', { class: 'u-no' + (l ? '' : ' is-vacant'), text: u.unit_number || u.id }),
            l ? personAvatar(name) : null,
            el('span', { class: 'row-main' }, [el('strong', {}, [l ? name : 'Vacant', more ? el('span', { class: 'u-more', text: ' +' + more }) : null]),
              el('small', { text: l ? (l.end_date ? 'lease to ' + date(l.end_date) : 'open-ended lease') : 'ready to let' })]),
            el('span', { class: 'row-end' }, [el('b', { class: 'num', text: money(l ? store.currentRent(l) : u.rent_amount) }), el('small', { text: l ? 'per month' : 'market rent' })])
          ]),
          el('div', { class: 'pq-specs' }, [
            u.bedrooms || u.bathrooms ? el('span', {}, [icon('home', 13), [u.bedrooms ? u.bedrooms + ' BR' : '', u.bathrooms ? u.bathrooms + ' bath' : ''].filter(Boolean).join(' · ')]) : null,
            u.area_sqft ? el('span', {}, [icon('grid', 13), Number(u.area_sqft).toLocaleString('en-IN') + ' sq ft']) : null,
            u.floor !== undefined && u.floor !== null && u.floor !== '' ? el('span', { text: 'Floor ' + u.floor }) : null,
            u.furnishing ? el('span', { text: u.furnishing }) : null,
            u.deposit_amount ? el('span', {}, [icon('shield', 13), 'Deposit ' + money(u.deposit_amount)]) : null
          ]),
          due > 0 || (left !== null && left >= 0 && left <= 60) ? el('div', { class: 'pq-specs' }, [
            due > 0 ? badge(money(due) + ' due', 'danger') : null,
            left !== null && left >= 0 && left <= 60 ? badge(`Lease ends in ${left} days`, 'warn') : null
          ]) : null
        ]);
      }) : [el('p', { class: 'muted', text: 'No units yet.' })])),
      section('Money', later(() => store.detail('properties', p.id), (s) => {
        const net = (s.collected || 0) - (s.spent || 0);
        return lines([['Collected', money(s.collected || 0), 'num up'], ['Spent', money(s.spent || 0), 'num']],
                     ['Net', money(net), net >= 0 ? 'up' : 'neg']);
      })),
      section('Property details', lines([
        ['Property ID', copyable(p.id, { label: 'Property ID', mono: true })],
        ['Owner', p.owner_name], ['Purchased', p.purchase_date ? date(p.purchase_date) : null],
        ['Purchase price', paid ? money(paid) : null, 'num'], ['Current value', value ? money(value) : null, 'num'],
        growth !== null ? ['Appreciation', (growth >= 0 ? '+' : '') + growth + '%', growth >= 0 ? 'up' : 'neg'] : null
      ]))
    ],
    foot: [
      editBtn('properties', p),
      store.can('manager') ? btn('Add unit', 'plus', () => openEntityForm('units', null, { defaults: { property_id: p.id }, onSaved: () => { close({ instant: true }); refreshView(); } })) : null,
      openBtn('properties', p.id, 'Open property')
    ]
  });
  fill(drawer.querySelector('.dr-head'),
    el('span', { class: 'pq-sky', 'aria-hidden': 'true', html: house
      ? '<svg viewBox="0 0 220 120" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M30 120V72l50-34 50 34v48M18 80l62-46 62 46M130 120V84h66v36M124 90l39-28 39 28M66 120V92h28v28M44 84h12v12H44zM104 84h12v12h-12z"/></g></svg>'
      : '<svg viewBox="0 0 220 120" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M18 120V58h34v62M52 120V30h46v90M98 120V70h30v50M128 120V44h40v76M168 120V80h34v40M62 40h8M80 40h8M62 54h8M80 54h8M62 68h8M80 68h8M138 56h8M152 56h8M138 70h8M152 70h8"/></g></svg>' }),
    top(el('span', { class: 'glass-chip' }, [icon(house ? 'home' : 'building', 13), `${p.type || 'Property'} · ${p.status || 'Active'}`]), closeBtn),
    el('div', { class: 'pq-name', text: p.name }),
    el('div', { class: 'pq-addr' }, [icon('pin', 14), [p.address_line1, p.city, p.state, p.postal_code].filter(Boolean).join(', ') || '—']),
    el('div', { class: 'pq-kpis' }, [
      el('div', {}, [el('small', { text: 'Rent roll' }), el('strong', { class: 'num', text: money(roll) })]),
      el('div', {}, [el('small', { text: 'Outstanding' }), el('strong', { class: 'num' + (owed > 0 ? ' neg' : ''), text: money(owed) })]),
      el('div', {}, [el('small', { text: 'Occupancy' }), el('strong', { text: `${let_}/${units.length}${units.length ? ' · ' + Math.round(let_ / units.length * 100) + '%' : ''}` })])
    ])
  );
  return { drawer, closeBtn };
}

// ── unit ────────────────────────────────────────────────────────────────────

function unitView(u) {
  const l = store.activeLeaseForUnit(u.id);
  const owed = store.owedBy('units', u.id);
  const name = l ? store.label('tenants', l.tenant_id) : '';
  const tenant = l ? store.byId('tenants', l.tenant_id) : null;
  const { drawer, closeBtn } = frame({
    label: 'Quick view · ' + store.label('units', u.id),
    headClass: 'pq-head ' + coverOf(u.property_id),
    head: [],
    body: [
      section('Lease', l ? el('div', { class: 'qv-who' }, [
        personAvatar(name), el('span', { class: 'row-main' }, [el('strong', { text: name }), el('small', {}, [el('span', { class: 'mono', text: l.id }), l.end_date ? ' · to ' + date(l.end_date) : ''])]),
        contactGo(tel(tenant?.phone), 'phone', 'Call'), contactGo(wa(tenant?.phone), 'whatsapp', 'WhatsApp')
      ]) : el('p', { class: 'muted', text: 'Vacant — ready to let.' }), l ? termTrack(l) : null),
      section('Money', lines([
        ['Rent', money(l ? store.currentRent(l) : u.rent_amount) + ' / month', 'num'],
        ['Deposit', money(l ? store.depositLedger(l).held : u.deposit_amount) + (l ? ' held' : ' asked'), 'num']
      ], ['Balance due', money(owed), owed > 0 ? 'neg' : ''])),
      section('Unit', el('div', { class: 'pq-specs' }, [
        u.bedrooms ? el('span', {}, [icon('home', 13), u.bedrooms + ' BR']) : null,
        u.bathrooms ? el('span', { text: u.bathrooms + ' bath' }) : null,
        u.area_sqft ? el('span', {}, [icon('grid', 13), Number(u.area_sqft).toLocaleString('en-IN') + ' sq ft']) : null,
        u.floor !== undefined && u.floor !== null && u.floor !== '' ? el('span', { text: 'Floor ' + u.floor }) : null,
        u.furnishing ? el('span', { text: u.furnishing }) : null,
        ...String(u.amenities || '').split(',').map(x => x.trim()).filter(Boolean).map(x => el('span', { text: x }))
      ]))
    ],
    foot: [editBtn('units', u), openBtn('units', u.id, 'Open unit')]
  });
  fill(drawer.querySelector('.dr-head'),
    top(el('span', { class: 'glass-chip' }, [icon('grid', 13), u.status || (l ? 'Occupied' : 'Vacant')]), closeBtn),
    el('div', { class: 'pq-name', text: 'Unit ' + (u.unit_number || u.id) }),
    el('div', { class: 'pq-addr' }, [icon('building', 14), store.label('properties', u.property_id)]),
    el('div', { class: 'pq-kpis' }, [
      el('div', {}, [el('small', { text: l ? 'Rent' : 'Market rent' }), el('strong', { class: 'num', text: money(l ? store.currentRent(l) : u.rent_amount) })]),
      el('div', {}, [el('small', { text: 'Outstanding' }), el('strong', { class: 'num' + (owed > 0 ? ' neg' : ''), text: money(owed) })]),
      el('div', {}, [el('small', { text: 'Tenant' }), el('strong', { text: name ? name.split(' ')[0] : '—' })])
    ])
  );
  return { drawer, closeBtn };
}

// ── lease ───────────────────────────────────────────────────────────────────

function leaseView(l) {
  const tenantName = store.label('tenants', l.tenant_id);
  const tenant = store.byId('tenants', l.tenant_id);
  const ledger = store.depositLedger(l);
  const pending = store.pendingIncrease(l);
  const others = store.currentOccupants(l);
  const { drawer, closeBtn } = frame({
    label: 'Quick view · ' + l.id,
    body: [
      section('Term', termTrack(l) || el('p', { class: 'muted', text: 'Open-ended' }),
        pending ? el('div', { class: 'qv-flag' }, [icon('trend', 15), `${pending.pct}% yearly increase from ${date(pending.anniversary)} waits for your decision · ${money(pending.current)} → ${money(pending.suggested)}`]) : null),
      section('People', el('div', { class: 'qv-people' }, [
        el('div', { class: 'qv-who' }, [personAvatar(tenantName), el('span', { class: 'row-main' }, [el('strong', { text: tenantName }), el('small', { text: 'Primary tenant' })]),
          contactGo(tel(tenant?.phone), 'phone', 'Call'), contactGo(wa(tenant?.phone), 'whatsapp', 'WhatsApp')]),
        ...others.map(o => {
          const n = store.label('tenants', o.tenant_id);
          const p = store.byId('tenants', o.tenant_id);
          return el('div', { class: 'qv-who' }, [personAvatar(n), el('span', { class: 'row-main' }, [el('strong', { text: n }), el('small', { text: [o.role || 'Occupant', o.relationship].filter(Boolean).join(' · ') })]),
            contactGo(tel(p?.phone), 'phone', 'Call')]);
        })
      ])),
      section('Money', later(() => store.detail('leases', l.id), (s) => lines([
        ['Rent', money(store.currentRent(l)) + ' / month', 'num'],
        ['Rent day', rentDayLabel(l.rent_day) || null],
        Number(l.escalation_pct) ? ['Escalation', l.escalation_pct + '% yearly, when approved'] : null,
        ['Collected', money(s.collected || 0), 'num up'],
        ['Deposit held', money(ledger.held), 'num']
      ], ['Outstanding', money(s.outstanding || 0), (s.outstanding || 0) > 0 ? 'neg' : ''])))
    ],
    foot: [editBtn('leases', l), openBtn('leases', l.id, 'Open lease')]
  });
  const unit = store.byId('units', l.unit_id);
  fill(drawer.querySelector('.dr-head'),
    top(badge(l.status), closeBtn),
    el('div', { class: 'qv-lease-id' }, [
      el('span', { class: 'lc-unit ' + coverOf(l.property_id), text: unit?.unit_number || '' }),
      el('div', {}, [el('div', { class: 'tq-name', text: tenantName }),
        el('div', { class: 'muted' }, [store.label('properties', l.property_id) + ' · ', el('span', { class: 'mono', text: l.id })])])
    ]),
    el('div', { class: 'pq-kpis plain' }, [
      el('div', {}, [el('small', { text: 'Rent' }), el('strong', { class: 'num', text: money(store.currentRent(l)) })]),
      el('div', {}, [el('small', { text: 'Deposit held' }), el('strong', { class: 'num', text: money(ledger.held) })]),
      el('div', {}, [el('small', { text: 'Ends' }), el('strong', { text: l.end_date ? date(l.end_date) : 'Open' })])
    ])
  );
  return { drawer, closeBtn };
}

// ── invoice ─────────────────────────────────────────────────────────────────

const INVOICE_TONE = { Paid: 'ok', Partial: 'warn', Overdue: 'danger', Unpaid: 'info', Draft: 'muted', Void: 'muted' };

function invoiceView(inv) {
  const { drawer, closeBtn } = frame({
    label: 'Quick view · ' + inv.id,
    body: [later(() => store.detail('invoices', inv.id), (d) => {
      const row = d.row || inv;
      const items = d.items || [];
      const pays = d.payments || [];
      const total = Number(row.total || row.amount || 0);
      const paid = Number(row.amount_paid || 0);
      const pct = total ? Math.min(100, Math.round(paid / total * 100)) : 0;
      const tenant = store.byId('tenants', row.tenant_id);
      const name = store.label('tenants', row.tenant_id);
      return el('div', { class: 'qv-stack' }, [
        section('Tenant', el('div', { class: 'qv-who' }, [personAvatar(name), el('span', { class: 'row-main' }, [el('strong', { text: name }),
          el('small', { text: row.unit_id ? store.label('units', row.unit_id) : (row.property_id ? store.label('properties', row.property_id) : '') })]),
          contactGo(tel(tenant?.phone), 'phone', 'Call'), contactGo(wa(tenant?.phone), 'whatsapp', 'WhatsApp')])),
        section('Charges', lines((items.length ? items : [{ description: row.type || 'Charge', amount: row.amount }])
          .map(it => [it.description || it.category || 'Charge', money(it.amount), 'num']),
          ['Total', money(total)])),
        section('Payments', pays.length ? el('div', { class: 'qv-tl' }, pays.map(p => el('div', { class: 'tl' }, [
          el('span', { class: 'icon-tile t-ok', 'aria-hidden': 'true' }, [icon('card', 15)]),
          el('div', {}, [el('strong', { text: money(p.amount) + ' received' }), el('small', { text: [date(p.payment_date), p.method, p.reference].filter(Boolean).join(' · ') })])
        ]))) : el('p', { class: 'muted', text: 'No payments yet.' }),
        el('div', { class: 'qv-term' }, [el('div', { class: 'term-dates' }, [el('span', { text: 'Paid ' + money(paid) }), el('span', { text: pct + '%' })]),
          el('div', { class: 'track' }, [el('span', { class: 'is-ok', style: `width:${pct}%` })])]))
      ]);
    })],
    foot: [
      btn('View / print', 'print', async () => { const m = await import('../views/invoices.js'); close({ instant: true }); m.showInvoice(inv); }),
      store.can('manager') && Number(inv.balance) > 0 && !['Void', 'Draft'].includes(inv.status)
        ? btn('Record payment', 'card', async () => { const m = await import('../views/invoices.js'); close({ instant: true }); m.recordPaymentFor(inv, () => refreshView()); }, true)
        : openBtn('invoices', inv.id, 'Open invoice')
    ]
  });
  fill(drawer.querySelector('.dr-head'),
    top(badge(inv.status, INVOICE_TONE[inv.status]), closeBtn),
    el('div', { class: 'mono qv-kicker', text: [inv.id, inv.type, inv.due_date ? 'due ' + date(inv.due_date) : ''].filter(Boolean).join(' · ') }),
    el('div', { class: 'dr-amount num', text: money(inv.balance) }),
    el('div', { class: 'muted', text: `balance due of ${money(inv.total || inv.amount)} billed` })
  );
  return { drawer, closeBtn };
}

// ── anything else: its fields, read-only ────────────────────────────────────

const GLYPH = { payments: 'card', expenses: 'receipt', maintenance: 'wrench', documents: 'folder' };
const AMOUNT = { payments: 'amount', expenses: 'amount', maintenance: 'cost' };

function genericView(entity, row) {
  const def = entities[entity];
  const title = row.title || row.description || store.label(entity, row.id) || row.id;
  const amountKey = AMOUNT[entity];
  const titleKey = row.title ? 'title' : 'description';
  const fields = def.fields.filter(f => !['id', 'notes', 'title', 'status', titleKey, amountKey].includes(f.key));
  const { drawer, closeBtn } = frame({
    label: 'Quick view · ' + title,
    body: [
      section('Details', lines([['ID', copyable(row.id, { label: def.singular + ' ID', mono: true })],
        ...fields.map(f => {
          const v = fieldValue(entity, f, row);
          return [f.label.replace(/\s*\(.*\)$/, ''), v === '—' ? null : v];
        })])),
      row.notes ? section('Notes', el('p', { class: 'prewrap qv-notes', text: row.notes })) : null
    ],
    foot: [editBtn(entity, row), openBtn(entity, row.id, 'Open ' + def.singular.toLowerCase())]
  });
  fill(drawer.querySelector('.dr-head'),
    top(row.status ? badge(row.status) : el('span', { class: 'glass-chip' }, [icon(GLYPH[entity] || 'file', 13), def.singular]), closeBtn),
    el('div', { class: 'qv-generic' }, [
      el('span', { class: 'icon-tile t-accent', 'aria-hidden': 'true' }, [icon(GLYPH[entity] || 'file', 20)]),
      el('div', {}, [el('div', { class: 'muted qv-kicker', text: def.singular }), el('div', { class: 'tq-name', text: title })])
    ]),
    amountKey && Number(row[amountKey]) ? el('div', { class: 'dr-amount num', text: money(row[amountKey]) }) : null
  );
  return { drawer, closeBtn };
}

/**
 * Open the quick view for a record.
 * @param row the record itself, or its id for the collections held in the browser
 */
export function openQuickView(entity, row, opener = document.activeElement) {
  const r = typeof row === 'string' ? store.byId(entity, row) : (store.byId(entity, row?.id) || row);
  if (!r) return;
  const build = { tenants: tenantView, properties: propertyView, units: unitView, leases: leaseView, invoices: invoiceView }[entity];
  show(build ? build(r) : genericView(entity, r), opener);
}

/** The small eye button that opens it, for cards and lists. */
export function quickViewButton(entity, row, { cls = 'go qv-open' } = {}) {
  return el('button', {
    type: 'button', class: cls, title: 'Quick view', 'aria-label': 'Quick view',
    onClick: (e) => { e.stopPropagation(); openQuickView(entity, row, e.currentTarget); }
  }, [icon('eye', 15)]);
}

