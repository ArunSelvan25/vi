import { el, modal, toast } from '../ui.js';
import { store, REMOTE } from '../store.js';
import { entities, formFields, GSTIN_PATTERN } from '../schema.js';
import { occupantEditor } from './occupants.js';
import { splitSection, askAboutShares } from './split.js';
import { feature } from '../features.js';

/**
 * A choice among a growing table's rows — a payment's invoice. The browser
 * does not hold them all, so the current value is an option straight away
 * (a save that leaves it alone keeps it) and the rest are the same tenant's
 * rows, fetched from the server.
 */
function remoteOptions(select, field, value, record) {
  const entity = field.optionsFrom;
  if (value) select.append(el('option', { value, selected: true }, [store.label(entity, value)]));
  const tenantId = record && record.tenant_id;
  if (!tenantId) return;
  store.page(entity, { filters: { tenant_id: tenantId }, pageSize: 100 }).then((res) => {
    for (const option of select.options) if (option.value === String(value)) option.textContent = store.label(entity, value);
    for (const row of res.rows) {
      if (row.id === value) continue;
      select.append(el('option', { value: row.id }, [store.label(entity, row.id)]));
    }
  }).catch(() => { /* the current value stays; nothing else to offer */ });
}

/**
 * Build one input from a schema field.
 * @param record the values the form opened with — a remote choice uses it to narrow its options
 */
function inputFor(field, value, record) {
  const id = 'f_' + field.key;
  const common = { id, name: field.key, class: 'input', 'data-key': field.key };

  if (field.type === 'textarea') {
    return el('textarea', { ...common, rows: 3 }, [value ?? '']);
  }

  if (field.type === 'select' || field.type === 'ref') {
    const select = el('select', common);
    select.append(el('option', { value: '', text: field.blank || (field.required ? 'Select…' : '— none —') }));

    if (field.type === 'ref' && REMOTE.has(field.optionsFrom)) {
      remoteOptions(select, field, value, record);
      select.dataset.optionsFrom = field.optionsFrom;
      return select;
    }

    // options are plain strings, or { value, label } where the two differ
    const opts = field.type === 'ref'
      ? store.options(field.optionsFrom)
      : (field.options || []).map(o => (typeof o === 'object' ? o : { value: o, label: o }));

    for (const o of opts) {
      select.append(el('option', { value: o.value, selected: String(value) === String(o.value) }, [o.label]));
    }
    if (field.type === 'ref') select.dataset.optionsFrom = field.optionsFrom;
    if (field.dependsOn) select.dataset.dependsOn = field.dependsOn;
    return select;
  }

  const typeMap = { money: 'text', number: 'text', date: 'date', email: 'email', tel: 'tel', url: 'url',
                    password: 'password' };
  return el('input', {
    ...common,
    type: typeMap[field.type] || 'text',
    inputmode: field.type === 'money' || field.type === 'number' ? 'decimal' : null,
    autocomplete: field.autocomplete || null,
    step: field.type === 'money' ? '0.01' : (field.type === 'number' ? '1' : null),
    value: value ?? '',
    required: field.required || null
  });
}

/**
 * Opens a create/edit modal for an entity and returns the saved row.
 * `overrides` pre-fills (and locks) fields — used for "add unit to this property".
 */
export function openEntityForm(entity, row = null, { overrides = {}, defaults = {}, onSaved } = {}) {
  const def = entities[entity];
  const isEdit = !!row;
  // A field of a feature that is switched off is left out, and so is not sent:
  // the saved value stays as it is. One that already holds a value on this
  // record is still shown, so nothing in use is ever hidden from its own form.
  const inUse = (f) => {
    const v = row ? row[f.key] : '';
    return v !== '' && v !== null && v !== undefined && Number(v) !== 0 && v !== 'Monthly';
  };
  const fields = formFields(entity).filter(f => !f.feature || feature(f.feature) || inUse(f));
  // organisation defaults pre-fill a new record, so the settings page means
  // something rather than storing numbers nothing reads
  const orgDefaults = (!isEdit && entity === 'leases') ? {
    grace_days: store.settings.default_grace_days,
    late_fee: store.settings.default_late_fee
  } : {};
  // `defaults` only suggest (a ticket reported by the unit's tenant); `overrides` lock
  const values = { ...orgDefaults, ...(isEdit ? {} : defaults), ...(row || {}), ...overrides };

  const grid = el('div', { class: 'form-grid' });
  // the fields most records never change sit under "More options"
  const moreGrid = el('div', { class: 'form-grid' });
  const advanced = fields.filter(f => f.advanced);
  const more = advanced.length ? el('details', { class: 'form-more' }, [
    el('summary', {}, [
      el('span', { class: 'form-more-title', text: 'More options' }),
      el('small', { class: 'muted', text: advanced.map(f => f.label.toLowerCase()).join(', ') })
    ]),
    moreGrid
  ]) : null;
  const controls = {};
  const wrappers = {};
  /** Bring a field into view before pointing at it: open "More options" if it lives there. */
  const reveal = (key) => {
    if (more && advanced.some(f => f.key === key)) more.open = true;
    controls[key]?.focus();
  };

  for (const field of fields) {
    const control = inputFor(field, values[field.key], values);
    controls[field.key] = control;
    const locked = !isEdit && Object.prototype.hasOwnProperty.call(overrides, field.key);
    if (locked) control.setAttribute('disabled', '');

    (field.advanced ? moreGrid : grid).append(wrappers[field.key] = el('div', { class: 'field' + (field.type === 'textarea' ? ' field-wide' : '') }, [
      el('label', { for: 'f_' + field.key }, [
        field.label,
        field.required ? el('span', { class: 'req', text: ' *' }) : null
      ]),
      control,
      field.help ? el('small', { class: 'help', text: field.help }) : null
    ]));
  }

  // Unit dropdowns narrow to the selected property.
  const propertySelect = controls['property_id'];
  const unitSelect = controls['unit_id'];
  if (propertySelect && unitSelect) {
    const syncUnits = () => {
      const pid = propertySelect.value;
      const current = unitSelect.value;
      unitSelect.textContent = '';
      unitSelect.append(el('option', { value: '', text: 'Select…' }));
      for (const o of store.options('units', u => !pid || u.property_id === pid)) {
        unitSelect.append(el('option', { value: o.value, selected: o.value === current }, [o.label]));
      }
    };
    propertySelect.addEventListener('change', syncUnits);
    syncUnits();
    unitSelect.value = values.unit_id || '';
  }

  // A lease lists everyone else living in the unit right under its primary
  // tenant, and saves them in the same request as the lease itself.
  let occupants = null, split = null, syncOccCount = null;
  if (entity === 'leases' && controls['tenant_id']) {
    const primarySelect = controls['tenant_id'];
    occupants = occupantEditor({
      onChange: () => { split?.refresh(); syncOccCount?.(); },
      occupants: isEdit ? store.occupantsOf(row) : [],
      primary: () => primarySelect.value,
      // the term as saved; the server checks move dates against the term being saved
      lease: isEdit ? row : {},
      createPerson: (done) => openEntityForm('tenants', null, { onSaved: (tenant) => {
        // the primary tenant's list offers the new person too
        primarySelect.append(el('option', { value: tenant.id }, [store.label('tenants', tenant.id)]));
        done(tenant);
      } })
    });
    primarySelect.addEventListener('change', () => occupants.syncPrimary());
    // Everyone else on the lease, and who pays what, are opened when wanted:
    // most leases have one tenant who pays it all.
    const existing = isEdit ? store.occupantsOf(row) : [];
    const occCount = el('span', { class: 'panel-count', hidden: !existing.length, text: String(existing.length) });
    const occField = el('details', { class: 'field field-wide form-more occ-field', open: existing.length ? true : null }, [
      el('summary', {}, [
        el('span', { class: 'form-more-title' }, ['Other people living here', occCount]),
        el('small', { class: 'muted', text: 'co-tenants and occupants' })
      ]),
      el('small', { class: 'help', text: 'Everyone else living in the unit. Only the primary tenant is billed' +
        (feature('split_bills') ? ', unless the bills are split below.' : '.') }),
      occupants.el
    ]);
    wrappers['tenant_id'].after(occField);
    syncOccCount = () => {
      const n = occupants.value().length;
      occCount.hidden = !n;
      occCount.textContent = String(n);
    };

    // who pays what share, when the bills are split between the tenants
    if (feature('split_bills') || (isEdit && row.split_bills === true)) {
      split = splitSection({
        lease: isEdit ? row : null,
        primary: () => primarySelect.value,
        occupants: () => occupants.value(),
        startDate: () => controls['start_date']?.value || '',
        rent: () => Number(controls['rent_amount']?.value || 0)
      });
      primarySelect.addEventListener('change', () => split.refresh());
      controls['rent_amount']?.addEventListener('input', () => split.refresh());
      occField.append(split.el);
    }
  }

  // Picking a unit fills rent/deposit from the unit record.
  if (unitSelect && controls['rent_amount']) {
    unitSelect.addEventListener('change', () => {
      const unit = store.byId('units', unitSelect.value);
      if (!unit) return;
      if (!controls['rent_amount'].value) controls['rent_amount'].value = unit.rent_amount || '';
      if (controls['deposit_amount'] && !controls['deposit_amount'].value) {
        controls['deposit_amount'].value = unit.deposit_amount || '';
      }
    });
  }

  // A field that only means something for some values of another — the rent
  // day of a monthly lease — is hidden otherwise, and saved blank when hidden.
  const shown = (field) => !field.showWhen || Object.entries(field.showWhen)
    .every(([key, allowed]) => !controls[key] || allowed.includes(controls[key].value));
  const conditional = fields.filter(f => f.showWhen);
  const syncShown = () => { for (const f of conditional) wrappers[f.key].hidden = !shown(f); };
  for (const key of new Set(conditional.flatMap(f => Object.keys(f.showWhen)))) {
    controls[key]?.addEventListener('change', syncShown);
  }
  syncShown();

  const error = el('p', { class: 'form-error', hidden: true });
  const formEl = el('form', { class: 'entity-form', onSubmit: (e) => e.preventDefault() }, [error, grid, more]);

  const dialog = modal({
    title: (isEdit ? 'Edit ' : 'New ') + def.singular + (isEdit ? ' · ' + row.id : ''),
    body: formEl,
    width: 720,
    actions: [
      { label: 'Cancel' },
      {
        label: isEdit ? 'Save changes' : 'Create ' + def.singular.toLowerCase(),
        variant: 'btn-primary',
        onClick: async (e, close) => {
          const btn = e.currentTarget;
          const data = {};
          for (const field of fields) {
            let v = shown(field) ? controls[field.key].value : '';
            if (field.type === 'money' || field.type === 'number' || field.numeric) v = v === '' ? '' : Number(v);
            data[field.key] = v;
          }
          Object.assign(data, overrides);

          const missing = fields.filter(f => f.required && (data[f.key] === '' || data[f.key] === undefined));
          if (missing.length) {
            error.hidden = false;
            error.textContent = 'Required: ' + missing.map(f => f.label).join(', ');
            reveal(missing[0].key);
            return;
          }
          if (data.start_date && data.end_date && data.end_date < data.start_date) {
            error.hidden = false;
            error.textContent = 'End date cannot be before the start date.';
            return;
          }
          const occupantProblem = (occupants && occupants.validate()) || (split && split.problem());
          if (occupantProblem) {
            const occBox = formEl.querySelector('.occ-field');
            if (occBox) occBox.open = true;
            error.hidden = false;
            error.textContent = occupantProblem;
            return;
          }
          const badGstin = fields.find(f => f.pattern === 'gstin' && data[f.key] &&
            !GSTIN_PATTERN.test(String(data[f.key]).replace(/\s+/g, '').toUpperCase()));
          if (badGstin) {
            error.hidden = false;
            error.textContent = `${badGstin.label}: that is not a valid GSTIN (15 characters, starting with the state code).`;
            reveal(badGstin.key);
            return;
          }

          btn.disabled = true;
          btn.textContent = 'Saving…';
          try {
            // the version the form was opened on: a save over someone else's is refused
            const splitValue = split ? split.value() : null;
            if (splitValue) data.split_bills = splitValue.split_bills;
            const extra = occupants ? { occupants: occupants.value(), occupants_seen: occupants.seen,
                                        ...(splitValue && splitValue.split ? { split: splitValue.split } : {}) } : undefined;
            const attentionBefore = entity === 'leases' && isEdit ? store.splitAttention(row) : null;
            const saved = isEdit
              ? await store.update(entity, row.id, data, { expectedVersion: row._v, extra })
              : await store.create(entity, data, { extra });
            toast(`${def.singular} ${isEdit ? 'updated' : 'created'}`, 'ok');
            close();
            onSaved?.(saved);
            if (entity === 'leases' && saved && saved.id) askAboutShares(saved.id, attentionBefore, { onDone: () => onSaved?.(saved) });
          } catch (err) {
            btn.disabled = false;
            btn.textContent = isEdit ? 'Save changes' : 'Create ' + def.singular.toLowerCase();
            error.hidden = false;
            error.textContent = err.message;
          }
        }
      }
    ]
  });

  return dialog;
}

/** Generic small form modal for one-off actions (payment, user, settings). */
export function openActionForm({ title, fields, submitLabel = 'Save', width = 520, onSubmit }) {
  const controls = {};
  const grid = el('div', { class: 'form-grid' });

  for (const field of fields) {
    const control = inputFor(field, field.value, null);
    controls[field.key] = control;
    grid.append(el('div', { class: 'field' + (field.wide ? ' field-wide' : '') }, [
      el('label', { for: 'f_' + field.key }, [field.label, field.required ? el('span', { class: 'req', text: ' *' }) : null]),
      control,
      field.help ? el('small', { class: 'help', text: field.help }) : null
    ]));
  }

  const error = el('p', { class: 'form-error', hidden: true });
  return modal({
    title,
    width,
    body: el('form', { onSubmit: e => e.preventDefault() }, [error, grid]),
    actions: [
      { label: 'Cancel' },
      {
        label: submitLabel,
        variant: 'btn-primary',
        onClick: async (e, close) => {
          const btn = e.currentTarget;
          const data = {};
          for (const f of fields) {
            let v = controls[f.key].value;
            if (f.type === 'money' || f.type === 'number') v = v === '' ? '' : Number(v);
            data[f.key] = v;
          }
          const missing = fields.filter(f => f.required && (data[f.key] === '' || data[f.key] === undefined));
          if (missing.length) {
            error.hidden = false;
            error.textContent = 'Required: ' + missing.map(f => f.label).join(', ');
            return;
          }
          btn.disabled = true; btn.textContent = 'Working…';
          try {
            await onSubmit(data, close);
          } catch (err) {
            btn.disabled = false; btn.textContent = submitLabel;
            error.hidden = false; error.textContent = err.message;
          }
        }
      }
    ]
  });
}
