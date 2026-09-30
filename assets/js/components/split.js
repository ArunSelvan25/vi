import { el, icon, money, date, modal, toast, today, isoDate } from '../ui.js';
import { store } from '../store.js';
import { notice } from './detail.js';
import { api } from '../api.js';

/**
 * Split bills: the rent of a lease shared between its primary tenant and
 * co-tenants, each billed their own invoice for their share.
 *
 * Shares are dated. Turning the split on sets the first shares; every change
 * after that is a new split from a date, so months already billed keep the
 * shares they were billed with. Nothing re-spreads a share on its own — when a
 * payer moves out, rent after the move-out waits until someone sets new shares
 * here (docs/RENT_GENERATION.md, "Split bills").
 */

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const pct = (n) => round2(n) + '%';
const name = (id) => store.label('tenants', id);

export function dayAfter(d) {
  const x = new Date(String(d).slice(0, 10) + 'T00:00:00');
  x.setDate(x.getDate() + 1);
  return isoDate(x);
}

/**
 * Who can pay a share of a lease on `on`: the primary tenant, then every
 * co-tenant living there that day. Occupants never pay.
 *
 * @param occupants the lease's occupant rows (the form passes what is typed)
 */
export function payersOn(primaryId, occupants, on) {
  const people = primaryId ? [{ tenant_id: primaryId, role: 'Primary tenant' }] : [];
  for (const o of occupants || []) {
    if (!o.tenant_id || o.role !== 'Co-tenant' || o.tenant_id === primaryId) continue;
    if (o.move_in_date && on && o.move_in_date > on) continue;
    if (o.move_out_date && on && o.move_out_date < on) continue;
    people.push({ tenant_id: o.tenant_id, role: 'Co-tenant' });
  }
  return people;
}

/** "Anita 60% · Ravi 40%" */
export function sharesText(shares) {
  return (shares || []).map(s => `${name(s.tenant_id)} ${pct(s.share)}`).join(' · ');
}

/** Equal shares to the paisa, what is left over on the first (the primary tenant). */
function equalShares(n) {
  if (!n) return [];
  const each = Math.floor(10000 / n) / 100;
  const out = Array(n).fill(each);
  out[0] = round2(100 - each * (n - 1));
  return out;
}

/**
 * A % box for each person, with what that comes to of the rent, the running
 * total and an "Equal shares" button.
 *
 * @param rent () => the monthly rent to preview shares of, or 0
 * @returns {{ el, set(people, values), value(), problem() }}
 */
export function shareInputs({ rent = () => 0 } = {}) {
  const rows = el('div', { class: 'split-rows' });
  const total = el('p', { class: 'split-total small', role: 'status' });
  let inputs = [];

  const paint = () => {
    const sum = round2(inputs.reduce((s, x) => s + (Number(x.input.value) || 0), 0));
    const r = Number(rent()) || 0;
    for (const x of inputs) {
      const v = Number(x.input.value) || 0;
      x.preview.textContent = r && v > 0 ? money(round2(r * v / 100)) + ' of ' + money(r) : v > 0 ? '' : 'pays nothing';
    }
    total.textContent = sum === 100 ? 'Total 100%' : `Total ${sum}% — the shares must add up to 100%`;
    total.className = 'split-total small ' + (sum === 100 ? 'pos' : 'neg');
  };

  const equal = el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: () => {
    const shares = equalShares(inputs.length);
    inputs.forEach((x, i) => { x.input.value = shares[i]; });
    paint();
  } }, ['Equal shares']);

  return {
    el: el('div', { class: 'split-editor' }, [rows, el('div', { class: 'split-foot' }, [total, equal])]),
    /** Show a box for each of `people`, filled from `values` ({ tenant_id: share }). */
    set(people, values = {}) {
      rows.textContent = '';
      inputs = people.map(p => {
        const input = el('input', { class: 'input split-share', type: 'number', min: 0, max: 100, step: '0.01',
                                    inputmode: 'decimal', 'aria-label': 'Share for ' + name(p.tenant_id),
                                    value: values[p.tenant_id] !== undefined ? values[p.tenant_id] : '' });
        const preview = el('span', { class: 'muted small split-preview' });
        input.addEventListener('input', paint);
        rows.append(el('div', { class: 'split-row' }, [
          el('span', { class: 'split-name' }, [el('strong', { text: name(p.tenant_id) }), el('small', { class: 'muted', text: p.role })]),
          el('span', { class: 'split-input' }, [input, el('span', { class: 'muted', text: '%' })]),
          preview
        ]));
        return { tenant_id: p.tenant_id, input, preview };
      });
      equal.hidden = inputs.length < 2;
      paint();
    },
    /** Every box, typed values as they are; the server drops 0% and blank. */
    value: () => inputs.map(x => ({ tenant_id: x.tenant_id, share: x.input.value === '' ? 0 : Number(x.input.value) })),
    /** Why the shares cannot be saved, or null. */
    problem() {
      const paying = inputs.filter(x => Number(x.input.value) > 0);
      if (inputs.length < 2) return 'Add a co-tenant to the lease to split the bills with — occupants do not pay a share.';
      if (paying.length < 2) return 'At least two people must pay a share.';
      if (inputs.some(x => Number(x.input.value) < 0 || Number(x.input.value) > 100)) return 'Each share is between 0 and 100%.';
      const sum = round2(inputs.reduce((s, x) => s + (Number(x.input.value) || 0), 0));
      if (sum !== 100) return `The shares add up to ${sum}%. They must add up to exactly 100%.`;
      return null;
    }
  };
}

/**
 * The lease form's "Split bills between tenants". Turning it on sets the first
 * shares, from the first rent period not billed yet; a lease already split
 * shows its shares, which are changed with Update shares on the lease page.
 *
 * @param lease      the lease being edited, or null for a new one
 * @param primary    () => the primary tenant chosen in the form
 * @param occupants  () => the occupant rows as typed in the form
 * @param startDate  () => the lease start typed in the form
 * @param rent       () => the rent typed in the form
 * @returns {{ el, refresh(), value(), problem() }}
 */
export function splitSection({ lease = null, primary, occupants, startDate, rent }) {
  const wasOn = !!lease && lease.split_bills === true;
  const toggle = el('input', { type: 'checkbox', checked: wasOn });
  const from = el('input', { class: 'input', type: 'date', 'aria-label': 'Shares start from' });
  let fromTouched = false;
  from.addEventListener('change', () => { fromTouched = true; refresh(); });
  const shares = shareInputs({ rent });
  const typed = {};
  const body = el('div', { class: 'split-body stack' });

  // the first rent period not billed yet, for a lease that has been billed
  let firstUnbilled = null;
  if (lease && !wasOn && store.can('manager')) {
    api('rentCandidates', {}).then(res => {
      const c = res && res.leases.find(x => x.lease_id === lease.id);
      firstUnbilled = c ? ((c.periods[0] || c.joined || c.next || {}).start || null) : null;
      if (!fromTouched) refresh();
    }).catch(() => {});
  }

  function refresh() {
    body.textContent = '';
    if (!toggle.checked) {
      if (wasOn) body.append(notice('Rent not billed yet goes back to the primary tenant alone. Invoices already raised are not changed.', 'info'));
      return;
    }
    if (wasOn) {
      const now = store.splitOn(lease) || store.splitsOf(lease).slice(-1)[0];
      body.append(el('p', { class: 'small' }, [
        now ? [el('strong', { text: sharesText(now.shares) }), ` from ${date(now.effective_from)}.`] : 'No shares set yet.'
      ].flat()));
      body.append(el('p', { class: 'muted small', text:
        'Change the shares with Update shares on the lease page. Each change starts from a date, so months already billed keep their shares.' }));
      return;
    }
    if (!fromTouched) from.value = firstUnbilled || startDate() || today();
    for (const v of shares.value()) typed[v.tenant_id] = v.share || '';
    shares.set(payersOn(primary(), occupants(), from.value), typed);
    body.append(
      el('label', { class: 'split-from' }, [el('span', { class: 'muted small', text: 'Shares start from' }), from]),
      shares.el,
      el('p', { class: 'muted small', text: 'Rent periods starting on or after this date are billed one invoice per person. ' +
                                           'Earlier ones stay with the primary tenant.' })
    );
  }
  toggle.addEventListener('change', refresh);
  refresh();

  return {
    el: el('div', { class: 'field field-wide split-field' }, [
      el('label', { class: 'check-row' }, [toggle, el('span', {}, [
        el('strong', { text: 'Split bills between tenants' }),
        el('small', { class: 'help', text: ' — the primary tenant and each co-tenant get their own invoice for their share. Occupants never pay.' })
      ])]),
      body
    ]),
    refresh: () => { if (toggle.checked && !wasOn) refresh(); },
    /** What the lease save sends: the switch, and the first shares when turning it on. */
    value() {
      const on = toggle.checked;
      if (!on || wasOn) return { split_bills: on, split: null };
      return { split_bills: true, split: { effective_from: from.value, shares: shares.value(), reason: 'Split turned on' } };
    },
    problem() {
      if (!toggle.checked || wasOn) return null;
      if (!from.value) return 'Choose the date the shares start from.';
      return shares.problem();
    }
  };
}

/** Why a lease's shares need attention, in words. */
export function attentionText(a) {
  if (!a) return '';
  switch (a.reason) {
    case 'moved_out': return `${name(a.tenant_id)} moved out on ${date(a.move_out_date)}, and still has a share. ` +
      `Rent from ${date(a.from)} waits until the new shares are set.`;
    case 'not_on_lease': return `${name(a.tenant_id)} has a share but is no longer a co-tenant here. Rent waits until the new shares are set.`;
    case 'new_cotenant': return `${name(a.tenant_id)} is a co-tenant but pays no share yet.`;
    case 'no_split': return 'Split bills is on, but no shares are set.';
    default: return '';
  }
}

/**
 * Update shares: a new split from a date. Opened from the lease page, from a
 * held lease on Generate rent, and straight after a payer's move-out is saved.
 * The remaining people are filled in with their old share and nothing else:
 * the total shows what is missing until someone decides.
 */
export function openUpdateShares(lease, { onDone } = {}) {
  const a = store.splitAttention(lease);
  const latest = store.splitsOf(lease).slice(-1)[0] || null;
  const old = {};
  (latest ? latest.shares : []).forEach(s => { old[s.tenant_id] = s.share; });
  const error = el('p', { class: 'form-error', hidden: true });
  const from = el('input', { class: 'input', type: 'date', value: (a && a.from) || today(), min: lease.start_date || null,
                             max: lease.end_date || null, 'aria-label': 'New shares start from' });
  const reason = el('input', { class: 'input', maxlength: 300, placeholder: 'Why the shares are changing',
    value: a && a.reason === 'moved_out' ? `${name(a.tenant_id)} moved out on ${date(a.move_out_date)}`
         : a && a.reason === 'new_cotenant' ? `${name(a.tenant_id)} joined` : '' });
  const shares = shareInputs({ rent: () => store.currentRent(lease, from.value || today()) });
  const typed = { ...old };
  const draw = () => {
    for (const v of shares.value()) typed[v.tenant_id] = v.share === 0 && old[v.tenant_id] === undefined ? '' : v.share;
    shares.set(payersOn(lease.tenant_id, store.occupantsOf(lease), from.value), typed);
  };
  from.addEventListener('change', draw);
  draw();

  return modal({
    title: 'Update shares · ' + lease.id,
    width: 620,
    body: el('div', { class: 'stack' }, [
      a && a.reason !== 'no_split' ? notice(attentionText(a), a.reason === 'new_cotenant' ? 'info' : 'warn') : null,
      error,
      latest ? el('p', { class: 'muted small', text: `Now: ${sharesText(latest.shares)} (from ${date(latest.effective_from)}).` }) : null,
      el('div', { class: 'form-grid' }, [
        el('div', { class: 'field' }, [el('label', { text: 'New shares start from' }), from,
          el('small', { class: 'help', text: 'Rent periods starting on or after this date use the new shares.' })]),
        el('div', { class: 'field' }, [el('label', { text: 'Reason' }), reason])
      ]),
      shares.el
    ]),
    actions: [
      { label: 'Later' },
      {
        label: 'Save shares', variant: 'btn-primary',
        onClick: async (e, close) => {
          error.hidden = true;
          const problem = !from.value ? 'Choose the date the new shares start from.' : shares.problem();
          if (problem) { error.hidden = false; error.textContent = problem; return; }
          const btn = e.currentTarget;
          btn.disabled = true; btn.textContent = 'Saving…';
          try {
            await store.saveSplit(lease.id, { effective_from: from.value, shares: shares.value(), reason: reason.value.trim() });
            toast('Shares saved', 'ok');
            close();
            onDone?.();
          } catch (err) {
            btn.disabled = false; btn.textContent = 'Save shares';
            error.hidden = false; error.textContent = err.message;
          }
        }
      }
    ]
  });
}

/**
 * After a lease or its household is saved: when the save left the shares
 * needing a decision they did not need before — a payer moved out, a new
 * co-tenant — ask now. "Later" leaves the notice on the lease page.
 */
export function askAboutShares(leaseId, before, { onDone } = {}) {
  const lease = store.byId('leases', leaseId);
  const now = store.splitAttention(lease);
  if (!lease || !now || now.reason === 'no_split' || !store.can('manager')) return;
  if (before && JSON.stringify(before) === JSON.stringify(now)) return;
  openUpdateShares(lease, { onDone });
}

/** The lease page's "Rent split" panel body, or null for a lease that is not split. */
export function splitPanelBody(lease, { onChanged } = {}) {
  if (lease.split_bills !== true) return null;
  const splits = store.splitsOf(lease);
  const a = store.splitAttention(lease);
  const canEdit = store.can('manager');
  const now = store.splitOn(lease);
  const rent = store.currentRent(lease);
  const update = () => openUpdateShares(lease, { onDone: onChanged });
  const undo = async (s) => {
    try { await store.removeSplit(lease.id, s.effective_from); toast('Shares removed', 'ok'); onChanged?.(); }
    catch (err) { toast(err.message, 'danger'); }
  };
  return el('div', { class: 'stack' }, [
    a ? notice(attentionText(a), a.reason === 'new_cotenant' ? 'info' : 'warn',
               canEdit ? el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: update }, ['Update shares']) : null) : null,
    now
      ? el('div', { class: 'split-now' }, now.shares.map(s => el('div', { class: 'kv' }, [
          el('span', { text: name(s.tenant_id) }),
          el('strong', { text: `${pct(s.share)} · ${money(round2(rent * s.share / 100))}` })
        ])))
      : el('p', { class: 'muted small', text: splits.length ? `Split from ${date(splits[0].effective_from)}.` : 'No shares set.' }),
    splits.length > 1 || (splits[0] && splits[0].effective_from > today())
      ? el('div', { class: 'split-history' }, [
          el('p', { class: 'occ-subhead muted small', text: 'History' }),
          ...splits.slice().reverse().map((s, i) => el('div', { class: 'split-hist-row small' }, [
            el('span', { class: 'muted', text: 'from ' + date(s.effective_from) }),
            el('span', { text: sharesText(s.shares) + (s.reason ? ' — ' + s.reason : '') }),
            canEdit && i === 0 && splits.length > 1
              ? el('button', { class: 'icon-btn danger', type: 'button', title: 'Remove these shares (only if nothing was billed with them)',
                               'aria-label': 'Remove these shares', onClick: () => undo(s) }, [icon('trash', 14)])
              : null
          ]))
        ])
      : null,
    el('p', { class: 'muted small', text: 'Each rent period is billed as one invoice per person, for their share. Occupants never pay.' })
  ]);
}
