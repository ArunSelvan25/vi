import { el, icon, money, date, badge, daysBetween, today, personAvatar, whatsappLink } from '../ui.js';
import { store } from '../store.js';
import { navigate, refreshView } from '../router.js';
import { openEntityForm } from './form.js';
import { quickViewButton } from './quickview.js';

/**
 * The Properties, Tenants, Leases and Units pages in the approved sample's
 * style: cards, a summary band, filter pills, and for leases the decisions
 * waiting and a timeline. Display only — every figure is one the app already
 * holds (units, live leases, what is owed, the arrears list), read the same
 * way the record pages read it.
 */

const plural = (n, w, many) => `${n} ${n === 1 ? w : (many || w + 's')}`;

/** A soft cover colour per record, steady across visits. */
export function coverOf(id) {
  let h = 0;
  for (const ch of String(id || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return 'cover-' + (h % 4 + 1);
}

/** Line art for a cover: a skyline, or a house for villas and houses. */
const ART = {
  tower: `<svg viewBox="0 0 220 120" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round">
    <path d="M18 120V58h34v62M52 120V30h46v90M98 120V70h30v50M128 120V44h40v76M168 120V80h34v40"/>
    <path d="M62 40h8M80 40h8M62 54h8M80 54h8M62 68h8M80 68h8M62 82h8M80 82h8M62 96h8M80 96h8M138 56h8M152 56h8M138 70h8M152 70h8M138 84h8M152 84h8M138 98h8M152 98h8"/>
    <path d="M28 70h6M38 70h6M28 84h6M38 84h6M106 82h6M116 82h6M176 92h6M188 92h6"/></g></svg>`,
  house: `<svg viewBox="0 0 220 120" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round">
    <path d="M30 120V72l50-34 50 34v48M18 80l62-46 62 46M130 120V84h66v36M124 90l39-28 39 28"/>
    <path d="M66 120V92h28v28M44 84h12v12H44zM104 84h12v12h-12zM150 96h10v10h-10zM170 96h10v10h-10z"/>
    <path d="M205 120c0-14-6-24-6-24s-6 10-6 24M12 120c0-10 5-18 5-18s5 8 5 18"/></g></svg>`
};
const isHouse = (type) => /villa|house|bungalow|independent/i.test(type || '');

/** A small ring: a share out of 100. */
export function progressRing(pct, size = 54, title) {
  const r = size / 2 - 5, c = 2 * Math.PI * r;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('aria-hidden', 'true');
  for (const [cls, dash] of [['ring-bg', c], ['ring-fg', c * Math.max(0, Math.min(100, pct)) / 100]]) {
    const circle = document.createElementNS(ns, 'circle');
    circle.setAttribute('cx', String(size / 2)); circle.setAttribute('cy', String(size / 2)); circle.setAttribute('r', String(r));
    circle.setAttribute('class', cls);
    circle.setAttribute('stroke-dasharray', `${dash} ${c}`);
    svg.append(circle);
  }
  return el('span', { class: 'occ-ring', style: `width:${size}px;height:${size}px`, title: title || pct + '%' },
            [svg, el('b', { text: pct + '%' })]);
}

function stat(label, value, note, cls) {
  return el('div', {}, [
    el('small', { text: label }),
    el('strong', { class: 'num' + (cls ? ' ' + cls : ''), text: value }),
    note ? el('em', { class: typeof note === 'object' ? note.cls : '' }, [typeof note === 'object' ? note.text : note]) : null
  ]);
}

/** A summary figure: icon tile, label, value, a line under it. */
function bandStat(glyph, tone, label, value, note, valueCls, extra) {
  return el('div', { class: 'band-stat' }, [
    el('span', { class: 'icon-tile t-' + tone, 'aria-hidden': 'true' }, [icon(glyph, 18)]),
    el('div', {}, [
      el('small', { text: label }),
      el('strong', { class: 'num' + (valueCls ? ' ' + valueCls : ''), text: value }),
      extra || null,
      note ? el('em', { text: note }) : null
    ])
  ]);
}

/** What a tenant owes, and since when: from the dashboard's arrears list. */
function arrearsOf(tenantId) {
  return (store.dashboard?.arrears || []).find(a => a.tenant_id === tenantId) || null;
}

const daysLeft = (end) => (end ? daysBetween(today(), end) : null);
const termDone = (l) => {
  const span = l.start_date && l.end_date ? daysBetween(l.start_date, l.end_date) : 0;
  const left = daysLeft(l.end_date);
  return span > 0 ? Math.min(100, Math.max(0, Math.round((span - Math.max(left, 0)) / span * 100))) : 0;
};
const SOON = 60;
const WA_CC = () => store.settings.whatsapp_country_code || '91';
const endingSoon = (l) => l.status === 'Active' && !!l.end_date && daysLeft(l.end_date) >= 0 && daysLeft(l.end_date) <= SOON;

// ── properties ──────────────────────────────────────────────────────────────

export function propertiesBand() {
  const props = store.properties;
  if (!props.length) return null;
  const value = props.reduce((s, p) => s + (Number(p.current_value) || 0), 0);
  const paid = props.reduce((s, p) => s + (Number(p.purchase_price) || 0), 0);
  const growth = value && paid ? Math.round((value - paid) / paid * 1000) / 10 : null;
  const units = store.units;
  const let_ = units.filter(u => store.activeLeaseForUnit(u.id));
  const vacant = units.filter(u => !store.activeLeaseForUnit(u.id));
  const vacantRent = vacant.reduce((s, u) => s + (Number(u.rent_amount) || 0), 0);
  const owingUnits = units.filter(u => store.owedBy('units', u.id) > 0).length;
  const s = store.stats;
  return el('section', { class: 'port-band' }, [
    el('div', { class: 'pb-hero' }, [
      el('span', { class: 'hero-label', text: 'Portfolio value' }),
      el('div', { class: 'pb-num num', text: money(value) }),
      el('div', { class: 'pb-sub' }, [
        growth !== null ? el('span', { class: 'delta ' + (growth >= 0 ? 'delta-up' : 'delta-down') }, [icon('trend', 13), (growth >= 0 ? '+' : '') + growth + '%']) : null,
        el('span', { text: paid ? `since purchase · bought for ${money(paid, { compact: true })}` : 'current value of every property' })
      ])
    ]),
    el('div', { class: 'pb-stats' }, [
      bandStat('wallet', 'muted', 'Rent roll', money(s.monthly_rent_roll), `per month · ${plural(s.active_leases, 'active lease')}`),
      bandStat('home', 'ok', 'Occupancy', `${let_.length} / ${plural(units.length, 'unit')}`, null, '',
        el('div', { class: 'pb-seg', 'aria-hidden': 'true' }, units.map(u => el('span', {
          class: store.activeLeaseForUnit(u.id) ? 'on' : '', title: store.label('units', u.id) })))),
      bandStat('alert', 'danger', 'Outstanding', money(s.outstanding), owingUnits ? `across ${plural(owingUnits, 'unit')}` : 'nothing owed',
        s.outstanding > 0 ? 'is-danger' : ''),
      bandStat('key', 'warn', 'Vacant rent', money(vacantRent),
        vacant.length ? `per month unlet · ${vacant.slice(0, 3).map(u => u.unit_number || u.id).join(', ')}${vacant.length > 3 ? '…' : ''}` : 'every unit is let')
    ])
  ]);
}

export function propertyQuick() {
  const types = [...new Set(store.properties.map(p => p.type).filter(Boolean))];
  return types.length > 1
    ? types.map(t => ({ key: 'type:' + t, label: /s$/.test(t) ? t : t + 's', test: (p) => p.type === t }))
    : null;
}

export const propertiesSubtitle = () => {
  const units = store.units;
  const let_ = units.filter(u => store.activeLeaseForUnit(u.id)).length;
  return `${plural(store.properties.length, 'property', 'properties')} · ${plural(units.length, 'unit')} · ${let_} let, ${units.length - let_} vacant`;
};

function unitRow(unit) {
  const lease = store.activeLeaseForUnit(unit.id);
  const spec = [unit.bedrooms ? unit.bedrooms + ' BR' : null, unit.area_sqft ? Number(unit.area_sqft).toLocaleString('en-IN') + ' sq ft' : null, unit.furnishing]
    .filter(Boolean).join(' · ');
  if (!lease) {
    return el('div', { class: 'u-row vacant' }, [
      el('span', { class: 'u-no', text: unit.unit_number || unit.id }),
      el('div', { class: 'u-main' }, [
        el('div', { class: 'u-who' }, [el('span', { class: 'person-av ghost', 'aria-hidden': 'true' }, [icon('plus', 11)]),
          el('strong', { text: 'Vacant' }), badge(unit.status === 'Vacant' ? 'Ready to let' : unit.status, 'muted')]),
        spec ? el('small', { text: spec }) : null
      ]),
      el('div', { class: 'u-end' }, [el('b', { class: 'num', text: money(unit.rent_amount) }), el('small', { text: 'market rent' })])
    ]);
  }
  const others = store.currentOccupants(lease).length;
  const owed = store.owedBy('units', unit.id);
  const left = daysLeft(lease.end_date);
  const tags = [
    owed > 0 ? badge(money(owed) + ' due', 'danger') : null,
    left !== null && left >= 0 && left <= SOON ? badge(`Ends in ${left} day${left === 1 ? '' : 's'}`, 'warn') : null
  ].filter(Boolean);
  return el('div', { class: 'u-row' }, [
    el('span', { class: 'u-no', text: unit.unit_number || unit.id }),
    el('div', { class: 'u-main' }, [
      el('div', { class: 'u-who' }, [
        personAvatar(store.label('tenants', lease.tenant_id)),
        el('strong', { text: store.label('tenants', lease.tenant_id) }),
        others ? el('span', { class: 'u-more', text: '+' + others, title: store.occupantNames(lease).join(', ') }) : null
      ]),
      spec ? el('small', { text: spec }) : null
    ]),
    el('div', { class: 'u-end' }, [el('b', { class: 'num', text: money(store.currentRent(lease)) }), el('small', { text: '/ month' })]),
    tags.length ? el('div', { class: 'u-tags' }, tags) : null
  ]);
}

export function propertyCard(p) {
  const units = store.unitsOfProperty(p.id);
  const leases = units.map(u => store.activeLeaseForUnit(u.id));
  const let_ = leases.filter(Boolean).length;
  const pct = units.length ? Math.round(let_ / units.length * 100) : 0;
  const roll = leases.reduce((s, l) => s + (l ? Number(store.currentRent(l)) || 0 : 0), 0);
  const owed = store.owedBy('properties', p.id);
  const owingUnits = units.filter(u => store.owedBy('units', u.id) > 0).length;
  const value = Number(p.current_value) || 0, paid = Number(p.purchase_price) || 0;
  const growth = value && paid ? Math.round((value - paid) / paid * 1000) / 10 : null;
  const place = [p.address_line1, p.city, p.state, p.postal_code].filter(Boolean).join(', ');
  const since = p.purchase_date ? ' since ’' + String(p.purchase_date).slice(2, 4) : '';
  const house = isHouse(p.type);

  return el('article', { class: 'rec-card prop-card' }, [
    el('div', { class: 'pc-cover ' + coverOf(p.id) }, [
      el('span', { class: 'pc-art', html: house ? ART.house : ART.tower }),
      el('span', { class: 'glass-chip' }, [icon(house ? 'home' : 'building', 13), el('span', { text: p.type || 'Property' })]),
      p.city ? el('span', { class: 'glass-chip' }, [icon('pin', 13), el('span', { text: p.city })]) : null
    ]),
    el('div', { class: 'pc-body' }, [
      el('div', { class: 'pc-title' }, [
        el('div', {}, [el('h3', { text: p.name || p.id }), place ? el('p', { class: 'muted', text: place }) : null]),
        units.length ? progressRing(pct, 54, `${pct}% of units let`) : null
      ]),
      el('div', { class: 'pc-stats' }, [
        stat('Rent roll', money(roll), 'per month'),
        stat('Outstanding', money(owed), owed > 0 ? plural(owingUnits, 'unit') + ' owing' : 'all paid', owed > 0 ? 'is-danger' : ''),
        stat('Value', value ? money(value, { compact: true }) : '—',
             growth === null ? null : { text: (growth >= 0 ? '↗ +' : '↘ ') + growth + '%' + since, cls: growth >= 0 ? 'up' : 'down' })
      ]),
      units.length ? el('div', { class: 'pc-units' }, [
        el('div', { class: 'pc-units-head' }, [
          el('span', { class: 'sec-title', text: `Units · ${let_} of ${units.length} let` }),
          el('span', { class: 'u-dots', 'aria-hidden': 'true' }, leases.map(l => el('i', { class: l ? 'on' : '' })))
        ]),
        ...units.slice(0, 4).map(unitRow),
        units.length > 4 ? el('p', { class: 'u-more-line muted', text: `+ ${units.length - 4} more units` }) : null
      ]) : el('p', { class: 'muted pc-nounits', text: 'No units yet — add the first one.' })
    ]),
    el('div', { class: 'pc-foot' }, [
      store.can('manager') ? el('button', { class: 'btn btn-ghost btn-sm', type: 'button',
        onClick: () => openEntityForm('units', null, { defaults: { property_id: p.id }, onSaved: () => refreshView() }) },
        [icon('plus', 15), 'Add unit']) : null,
      el('span', { class: 'spacer' }),
      quickViewButton('properties', p),
      el('button', { class: 'btn btn-sm', type: 'button', onClick: () => navigate('properties/' + encodeURIComponent(p.id)) },
        ['Open', icon('arrow', 14)])
    ])
  ]);
}

/** The dashed tile after the last property: opens the same New property form. */
export function propertyAddTile(openNew) {
  if (!store.can('manager')) return null;
  return el('button', { type: 'button', class: 'add-tile', onClick: openNew }, [
    el('span', { class: 'add-plus', 'aria-hidden': 'true' }, [icon('plus', 22)]),
    el('strong', { text: 'Add a property' }),
    el('small', { text: 'Then add its units and lease them' })
  ]);
}

// ── tenants ─────────────────────────────────────────────────────────────────

export function tenantsSummary() {
  const tenants = store.tenants;
  if (!tenants.length) return null;
  const homes = tenants.map(t => store.homeOf(t.id));
  const primary = homes.filter(h => h && h.role === 'Primary').length;
  const co = homes.filter(h => h && h.role !== 'Primary').length;
  const owing = tenants.filter(t => store.owedBy('tenants', t.id) > 0);
  const owed = owing.reduce((s, t) => s + store.owedBy('tenants', t.id), 0);
  const overdue = (store.dashboard?.arrears || []).filter(a => a.oldest < today()).reduce((s, a) => s + Number(a.balance || 0), 0);
  const soon = store.leases.filter(endingSoon).sort((a, b) => a.end_date.localeCompare(b.end_date));
  const active = store.leases.filter(l => l.status === 'Active').length;
  return el('div', { class: 'summary-cards' }, [
    bandStat('users', 'muted', 'Active tenants', String(tenants.filter(t => t.status === 'Active').length), `${primary} primary · ${plural(co, 'co-tenant')}`),
    bandStat('wallet', 'danger', 'Owed by tenants', money(owed),
      owing.length ? `${plural(owing.length, 'tenant')}${overdue ? ' · ' + money(overdue) + ' overdue' : ''}` : 'nothing owed', owed > 0 ? 'is-danger' : ''),
    bandStat('calendar', 'warn', 'Leases ending soon', String(soon.length),
      soon.length ? `${store.label('tenants', soon[0].tenant_id)} · in ${daysLeft(soon[0].end_date)} days` : `none in the next ${SOON} days`),
    bandStat('shield', 'ok', 'Deposits held', money(store.stats.deposits_held), `for ${plural(active, 'lease')}`)
  ]);
}

export function tenantQuick() {
  return [
    { key: 'owing', label: 'Owing', test: (t) => store.owedBy('tenants', t.id) > 0 },
    { key: 'soon', label: 'Ending soon', test: (t) => { const h = store.homeOf(t.id); return !!h && endingSoon(h.lease); } },
    { key: 'co', label: 'Co-tenants', test: (t) => { const h = store.homeOf(t.id); return !!h && h.role !== 'Primary'; } }
  ];
}

export const tenantsSubtitle = () => {
  const homes = store.tenants.map(t => store.homeOf(t.id));
  const co = homes.filter(h => h && h.role !== 'Primary').length;
  const leases = store.leases.filter(l => l.status === 'Active').length;
  return `${plural(store.tenants.length, 'person', 'people')} · ${plural(leases, 'lease')} · ${plural(co, 'co-tenant')}`;
};

/** The tenant's standing as a chip: overdue, owing, billed to someone else, or their status. */
function standing(t, home, owed) {
  const a = arrearsOf(t.id);
  if (owed > 0 && a && a.oldest < today()) return badge('Overdue', 'danger');
  if (owed > 0) return badge('Balance due', 'warn');
  if (home && home.role !== 'Primary') return badge('Not billed', 'muted');
  return badge(t.status);
}

function contactButton(href, glyph, title, off) {
  const ext = /^https?:/.test(href);
  return off
    ? el('span', { class: 'go is-off', title, 'aria-label': title }, [icon(glyph, 15)])
    : el('a', { class: 'go', href, title, 'aria-label': title, target: ext ? '_blank' : null,
                rel: ext ? 'noopener noreferrer' : null }, [icon(glyph, 15)]);
}

export function tenantCard(t) {
  const home = store.homeOf(t.id);
  const lease = home?.lease || null;
  const owed = store.owedBy('tenants', t.id);
  const a = arrearsOf(t.id);
  const left = lease ? daysLeft(lease.end_date) : null;
  const ringCls = owed > 0 && a && a.oldest < today() ? ' ring-danger' : (owed > 0 || (left !== null && left <= SOON)) ? ' ring-warn' : '';
  const primaryName = lease && home.role !== 'Primary' ? store.label('tenants', lease.tenant_id) : '';
  const phone = String(t.phone || '').replace(/[^\d+]/g, '');

  return el('article', { class: 'rec-card tenant-card' }, [
    el('div', { class: 'tc-top' }, [
      personAvatar(t.full_name, 'xl' + ringCls),
      el('div', { class: 'tc-id' }, [
        el('h3', { text: t.full_name || t.id }),
        el('div', { class: 'tc-sub' }, [standing(t, home, owed), t.occupation ? el('span', { class: 'muted', text: t.occupation }) : null])
      ])
    ]),
    lease ? el('div', { class: 'tc-home' }, [
      el('span', { class: 'tc-home-icon ' + coverOf(lease.property_id) },
         [icon(isHouse(store.byId('properties', lease.property_id)?.type) ? 'home' : 'building', 16)]),
      el('div', {}, [
        el('strong', { text: store.label('units', lease.unit_id) }),
        el('small', { text: home.role === 'Primary' ? 'Primary tenant' : `${home.role || 'Co-tenant'} · with ${primaryName}` })
      ])
    ]) : el('div', { class: 'tc-home is-empty' }, [
      el('span', { class: 'tc-home-icon' }, [icon('building', 16)]),
      el('div', {}, [el('strong', { text: 'No live lease' }), el('small', { text: t.status === 'Prospect' ? 'Prospect' : 'Not living in a unit now' })])
    ]),
    el('div', { class: 'tc-money' }, [
      el('div', {}, [
        el('small', { text: 'Balance due' }),
        el('strong', { class: 'num' + (owed > 0 ? ' is-danger' : ' is-zero'), text: owed > 0 ? money(owed) : '—' }),
        el('em', { text: owed > 0
          ? (a ? (a.oldest < today() ? `${daysBetween(a.oldest, today())} days overdue` : `due ${date(a.oldest)}`) : 'unpaid invoices')
          : primaryName ? `Rent is billed to ${primaryName}` : 'nothing owed' })
      ]),
      lease && left !== null ? el('div', { class: 'tc-term' }, [
        el('small', { text: 'Lease' }),
        el('strong', { text: left >= 0 ? `${left} day${left === 1 ? '' : 's'} left` : 'Ended' }),
        el('div', { class: 'term-track', 'aria-hidden': 'true' }, [el('span', { class: left <= SOON ? 'is-warn' : '', style: `width:${termDone(lease)}%` })]),
        el('em', { text: 'to ' + date(lease.end_date) })
      ]) : el('div', {}, [el('small', { text: 'Lease' }), el('strong', { class: 'is-zero', text: '—' })])
    ]),
    el('div', { class: 'tc-foot' }, [
      t.phone ? el('span', { class: 'tc-phone' }, [icon('phone', 13), el('span', { text: t.phone })]) : el('span', { class: 'muted', text: 'No phone' }),
      el('span', { class: 'spacer' }),
      quickViewButton('tenants', t),
      contactButton('tel:' + phone, 'phone', t.phone ? 'Call ' + t.phone : 'No phone on file', !t.phone),
      contactButton(t.phone ? whatsappLink(t.phone, '', WA_CC()) : '', 'whatsapp', 'WhatsApp', !t.phone),
      contactButton('mailto:' + (t.email || ''), 'mail', t.email ? 'Email ' + t.email : 'No email on file', !t.email)
    ])
  ]);
}

// ── leases ──────────────────────────────────────────────────────────────────

export const leasesSubtitle = () => {
  const active = store.leases.filter(l => l.status === 'Active');
  const rent = active.reduce((s, l) => s + (Number(store.currentRent(l)) || 0), 0);
  return `${active.length} active · ${money(rent)} rent a month · ${money(store.stats.deposits_held)} deposits held`;
};

export function leaseQuick() {
  return [
    { key: 'active', label: 'Active', test: (l) => l.status === 'Active' },
    { key: 'soon', label: 'Ending soon', test: endingSoon },
    { key: 'ended', label: 'Ended', test: (l) => l.status === 'Expired' || l.status === 'Terminated' }
  ];
}

/**
 * What waits on the owner: leases ending soon (Renew) and yearly increases to
 * decide (Decide). The buttons open the same dialogs as everywhere else.
 */
export function leaseDecisions({ openRenewLease, openRentIncrease }) {
  const manager = store.can('manager');
  const ending = store.leases.filter(endingSoon).filter(l => !store.leases.some(n => n.renewed_from === l.id))
    .sort((a, b) => a.end_date.localeCompare(b.end_date));
  const increases = store.rentIncreases(30).filter(x => x.kind === 'pending');
  const cards = [
    ...ending.slice(0, 2).map(l => {
      const left = daysLeft(l.end_date);
      const held = store.depositLedger(l).held;
      return el('div', { class: 'dcard warn' }, [
        el('span', { class: 'icon-tile t-warn', 'aria-hidden': 'true' }, [icon('calendar', 18)]),
        el('div', { class: 'dc-main' }, [
          el('span', { class: 'dc-kicker', text: left === 0 ? 'Ends today' : `Ends in ${left} day${left === 1 ? '' : 's'}` }),
          el('strong', { text: `${store.label('tenants', l.tenant_id)} · ${store.label('units', l.unit_id)}` }),
          el('p', { text: `${l.id} ends ${date(l.end_date)}. Renew it${held > 0 ? `, or settle the ${money(held)} deposit at move-out` : ''}.` })
        ]),
        el('div', { class: 'dc-acts' }, [
          manager ? el('button', { class: 'btn btn-sm', type: 'button', onClick: () => openRenewLease(l, { onDone: () => refreshView() }) }, [icon('renew', 14), 'Renew']) : null,
          el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: () => navigate('leases/' + encodeURIComponent(l.id)) }, ['Open'])
        ])
      ]);
    }),
    ...increases.slice(0, 2).map(x => el('div', { class: 'dcard info' }, [
      el('span', { class: 'icon-tile t-info', 'aria-hidden': 'true' }, [icon('trend', 18)]),
      el('div', { class: 'dc-main' }, [
        el('span', { class: 'dc-kicker', text: 'Waiting for your approval' }),
        el('strong', { text: `Yearly increase · ${store.label('tenants', x.lease.tenant_id)} · ${store.label('units', x.lease.unit_id)}` }),
        el('p', { text: `${x.pct}% from ${date(x.anniversary)}: ${money(x.current)} → ${money(x.rent)}. Rent stays ${money(x.current)} until you approve.` })
      ]),
      el('div', { class: 'dc-acts' }, [
        manager ? el('button', { class: 'btn btn-sm', type: 'button', onClick: () => openRentIncrease(x.lease, { onDone: () => refreshView() }) }, [icon('check', 14), 'Decide']) : null,
        el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: () => navigate('leases/' + encodeURIComponent(x.lease.id)) }, ['Open'])
      ])
    ]))
  ];
  return cards.length ? el('div', { class: 'decide' }, cards) : null;
}

const monthStart = (iso) => String(iso).slice(0, 7) + '-01';
const addMonths = (iso, n) => {
  const [y, m] = String(iso).slice(0, 7).split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
};

/** Every live lease as a bar across the months, with today and the next increase marked. */
export function leaseTimeline() {
  const shown = store.leases.filter(l => l.start_date && l.end_date && (l.status === 'Active' || l.status === 'Upcoming'))
    .sort((a, b) => a.start_date.localeCompare(b.start_date));
  if (!shown.length) return null;
  const t = today();
  let from = monthStart(shown.reduce((m, l) => (l.start_date < m ? l.start_date : m), addMonths(t, -12)));
  let to = addMonths(shown.reduce((m, l) => (l.end_date > m ? l.end_date : m), addMonths(t, 6)), 1);
  if (from < addMonths(t, -24)) from = addMonths(t, -24);
  if (to > addMonths(t, 24)) to = addMonths(t, 24);
  const span = Math.max(1, daysBetween(from, to));
  const at = (iso) => Math.max(0, Math.min(100, daysBetween(from, iso) / span * 100));

  const months = [];
  for (let m = from; m < to; m = addMonths(m, 1)) months.push(m);
  const axis = el('div', { class: 'ltl-axis' }, months.map(m => {
    const [y, mo] = m.split('-').map(Number);
    const d = new Date(y, mo - 1, 1);
    const jan = mo === 1 || m === from;
    return el('span', { class: 'ltl-m' + (jan ? ' ay' : ''), style: `left:${at(m)}%`,
      text: jan ? d.toLocaleDateString('en-IN', { month: 'short' }) + ' ' + String(y).slice(2)
                : d.toLocaleDateString('en-IN', { month: 'narrow' }) });
  }));

  const rows = shown.map(l => {
    const left = at(l.start_date), right = at(l.end_date);
    const width = Math.max(2, right - left);
    const soon = endingSoon(l);
    const passed = Math.max(0, Math.min(100, (at(t) - left) / width * 100));
    const pending = store.pendingIncrease(l);
    const name = store.label('tenants', l.tenant_id);
    return el('div', { class: 'ltl-row' }, [
      el('button', {
        type: 'button', class: 'ltl-bar' + (soon ? ' is-soon' : ''), style: `left:${left}%;width:${width}%;--done:${passed}%`,
        title: `${name} · ${store.label('units', l.unit_id)} · ${date(l.start_date)} – ${date(l.end_date)}`,
        onClick: () => navigate('leases/' + encodeURIComponent(l.id))
      }, [
        personAvatar(name),
        el('strong', { text: name }),
        el('span', { class: 'ltl-unit', text: '· ' + (store.byId('units', l.unit_id)?.unit_number || '') }),
        width > 30 ? el('span', { class: 'ltl-rent', text: money(store.currentRent(l)) + '/mo' }) : null
      ]),
      pending ? el('span', { class: 'ltl-inc', style: `left:${at(pending.anniversary)}%`,
                             title: `Yearly increase from ${date(pending.anniversary)} · waiting for a decision` }) : null
    ]);
  });

  const scroller = el('div', { class: 'ltl-scroll' }, [
    el('div', { class: 'ltl' }, [
      axis,
      el('div', { class: 'ltl-rows' }, rows),
      el('span', { class: 'ltl-today', style: `left:${at(t)}%` }, [el('b', { text: 'Today' })])
    ])
  ]);
  // on a narrow screen, open on today rather than on the oldest month
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (scroller.scrollWidth > scroller.clientWidth) {
      scroller.scrollLeft = Math.max(0, scroller.scrollWidth * at(t) / 100 - scroller.clientWidth / 2);
    }
  }));
  return el('section', { class: 'panel ltl-panel' }, [
    el('header', { class: 'panel-head' }, [
      el('h3', { text: 'Lease timeline' }),
      el('div', { class: 'legend' }, [
        el('span', {}, [el('i', { class: 'lg-ok' }), 'Running']),
        el('span', {}, [el('i', { class: 'lg-warn' }), `Ends within ${SOON} days`]),
        el('span', {}, [el('i', { class: 'lg-inc' }), 'Yearly increase'])
      ])
    ]),
    el('div', { class: 'panel-body' }, [scroller])
  ]);
}

export function leaseCard(l) {
  const others = store.currentOccupants(l).length;
  const rent = store.currentRent(l);
  const left = daysLeft(l.end_date);
  const live = l.status === 'Active';
  const soon = endingSoon(l);
  const increase = live ? store.pendingIncrease(l) : null;
  const held = store.depositLedger(l).held;
  const owed = store.owedBy('tenants', l.tenant_id);
  const a = arrearsOf(l.tenant_id);
  const unit = store.byId('units', l.unit_id);
  const names = [store.label('tenants', l.tenant_id), ...store.occupantNames(l)];

  return el('article', { class: 'rec-card lease-card' + (live ? '' : ' is-past') }, [
    el('span', { class: 'lc-unit ' + coverOf(l.property_id), text: unit?.unit_number || l.unit_id }),
    el('div', { class: 'lc-id' }, [
      el('div', { class: 'lc-who' }, [
        el('span', { class: 'av-stack' }, names.slice(0, 3).map(n => personAvatar(n))),
        el('strong', { text: store.label('tenants', l.tenant_id) }),
        others ? el('span', { class: 'lc-more', title: store.occupantNames(l).join(', '), text: '+' + others }) : null
      ]),
      el('p', { class: 'muted' }, [store.label('properties', l.property_id) + ' · ', el('span', { class: 'mono-id', text: l.id })])
    ]),
    l.start_date && l.end_date ? el('div', { class: 'lc-term' }, [
      el('div', { class: 'lc-term-head' }, [
        el('span', { text: date(l.start_date) }),
        el('strong', { class: soon ? 'is-warn' : '', text: !live ? (l.status || 'Ended') : left >= 0 ? `${left} day${left === 1 ? '' : 's'} left` : 'Past end date' }),
        el('span', { text: date(l.end_date) })
      ]),
      el('div', { class: 'term-track', 'aria-hidden': 'true' }, [el('span', { class: soon ? 'is-warn' : '', style: `width:${termDone(l)}%` })])
    ]) : el('div', { class: 'lc-term muted', text: 'No end date' }),
    el('div', { class: 'lc-fig' }, [
      el('small', { text: 'Rent' }), el('strong', { class: 'num', text: money(rent) }),
      el('em', { text: Number(l.escalation_pct) ? `+${Number(l.escalation_pct)}% yearly` : 'fixed' })
    ]),
    el('div', { class: 'lc-fig' }, [
      el('small', { text: 'Deposit' }), el('strong', { class: 'num' + (held > 0 ? '' : ' is-zero'), text: held > 0 ? money(held) : '—' }),
      el('em', { text: held > 0 ? 'held' : String(l.deposit_status || 'none held').toLowerCase() })
    ]),
    el('div', { class: 'lc-fig' }, [
      el('small', { text: 'Balance' }), el('strong', { class: 'num' + (owed > 0 ? ' is-danger' : ' is-zero'), text: owed > 0 ? money(owed) : '—' }),
      el('em', { text: owed > 0 ? (a && a.oldest < today() ? 'overdue' : a ? 'due ' + date(a.oldest) : 'unpaid') : 'all paid' })
    ]),
    el('div', { class: 'lc-flags' }, [
      badge(l.status),
      increase ? badge('Increase pending', 'info') : soon ? badge('Ending soon', 'warn') : null
    ]),
    quickViewButton('leases', l, { cls: 'go qv-open lc-qv' })
  ]);
}

// ── units ───────────────────────────────────────────────────────────────────

export const unitsSubtitle = () => {
  const units = store.units;
  const let_ = units.filter(u => store.activeLeaseForUnit(u.id)).length;
  return `${plural(units.length, 'unit')} · ${let_} let, ${units.length - let_} vacant · across ${plural(store.properties.length, 'property', 'properties')}`;
};

export function unitQuick() {
  return [
    { key: 'let', label: 'Let', test: (u) => !!store.activeLeaseForUnit(u.id) },
    { key: 'vacant', label: 'Vacant', test: (u) => !store.activeLeaseForUnit(u.id) }
  ];
}

export function unitCard(u) {
  const lease = store.activeLeaseForUnit(u.id);
  const prop = store.byId('properties', u.property_id);
  const owed = store.owedBy('units', u.id);
  const left = lease ? daysLeft(lease.end_date) : null;
  const spec = [u.bedrooms ? u.bedrooms + ' BR' : null, u.bathrooms ? u.bathrooms + ' bath' : null,
                u.area_sqft ? Number(u.area_sqft).toLocaleString('en-IN') + ' sq ft' : null].filter(Boolean).join(' · ');
  return el('article', { class: 'rec-card unit-card' }, [
    el('div', { class: 'tc-top' }, [
      el('span', { class: 'lc-unit ' + coverOf(u.property_id), text: u.unit_number || u.id }),
      el('div', { class: 'tc-id' }, [
        el('h3', { text: prop?.name || store.label('properties', u.property_id) }),
        el('div', { class: 'tc-sub' }, [badge(u.status), u.furnishing ? el('span', { class: 'muted', text: u.furnishing }) : null])
      ])
    ]),
    lease ? el('div', { class: 'tc-home' }, [
      personAvatar(store.label('tenants', lease.tenant_id)),
      el('div', {}, [el('strong', { text: store.label('tenants', lease.tenant_id) }), el('small', { text: `${lease.id} · to ${date(lease.end_date)}` })])
    ]) : el('div', { class: 'tc-home is-empty' }, [
      el('span', { class: 'person-av ghost', 'aria-hidden': 'true' }, [icon('plus', 12)]),
      el('div', {}, [el('strong', { text: 'Vacant' }), el('small', { text: 'Ready to let' })])
    ]),
    el('div', { class: 'tc-money' }, [
      el('div', {}, [el('small', { text: lease ? 'Rent' : 'Market rent' }),
        el('strong', { class: 'num', text: money(lease ? store.currentRent(lease) : u.rent_amount) }), el('em', { text: 'per month' })]),
      el('div', {}, [el('small', { text: owed > 0 ? 'Balance due' : 'Deposit' }),
        el('strong', { class: 'num' + (owed > 0 ? ' is-danger' : ''), text: money(owed > 0 ? owed : u.deposit_amount) }),
        el('em', { text: owed > 0 ? 'unpaid' : left !== null && left <= SOON && left >= 0 ? `lease ends in ${left} days` : 'deposit asked' })])
    ]),
    el('div', { class: 'tc-foot' }, [
      el('span', { class: 'muted', text: spec || u.id }),
      el('span', { class: 'spacer' }),
      quickViewButton('units', u)
    ])
  ]);
}
