import { el, toast, modal, isoDate, downloadBlob } from '../ui.js';
import { store } from '../store.js';
import { api } from '../api.js';
import { config } from '../config.js';
import { entities } from '../schema.js';

/**
 * Settings → Export data: a copy of all or part of the data as one Excel
 * file, a tab per choice plus a "Read me". The server sends whole tables, read
 * at one moment (exportData in backend.js); the tabs are laid out here.
 * Administrators only — the server refuses anyone else.
 */

/** What can be chosen, in groups. `tables` are exported as tabs; `needs` are only read to build the tab. */
export const CHOICES = [
  { group: 'Portfolio', key: 'properties', label: 'Properties', tables: ['Properties'] },
  { group: 'Portfolio', key: 'units', label: 'Units', tables: ['Units'] },
  { group: 'People', key: 'tenants', label: 'Tenants', tables: ['Tenants'] },
  { group: 'People', key: 'leases', label: 'Leases',
    help: 'with occupants, rent shares, rent increases and rent billed outside the app',
    tables: ['Leases', 'LeaseTenants', 'LeaseSplits', 'RentIncreases', 'RentOffline'] },
  { group: 'Money', key: 'transactions', label: 'Transactions',
    help: 'every invoice, payment and expense on one sheet, by date', tables: [],
    needs: ['Invoices', 'Payments', 'Expenses'] },
  { group: 'Money', key: 'invoices', label: 'Invoices', help: 'with their lines', tables: ['Invoices', 'InvoiceItems'] },
  { group: 'Money', key: 'payments', label: 'Payments', tables: ['Payments'] },
  { group: 'Money', key: 'expenses', label: 'Expenses', tables: ['Expenses'] },
  { group: 'Upkeep', key: 'repairs', label: 'Repairs', help: 'maintenance tickets', tables: ['Maintenance'] },
  { group: 'Upkeep', key: 'documents', label: 'Documents', help: 'the links, not the files', tables: ['Documents'] },
  { group: 'Admin', key: 'settings', label: 'Settings', tables: ['Settings'] },
  { group: 'Admin', key: 'team', label: 'Team members', help: 'never passwords', tables: ['Users'] },
  { group: 'Admin', key: 'audit', label: 'Audit log', tables: ['ActivityLog'] }
];

/** Each table's tab, and what it holds — for the Read me. */
const TABS = {
  Properties: ['Properties', 'Buildings and plots'],
  Units: ['Units', 'Flats, shops and rooms, each in a property'],
  Tenants: ['Tenants', 'People and businesses renting'],
  Leases: ['Leases', 'Who rents which unit, from when, at what rent'],
  LeaseTenants: ['Occupants', 'Co-tenants and occupants living on a lease besides its primary tenant'],
  LeaseSplits: ['Rent shares', 'Who pays what share of a lease with split bills, and from when'],
  RentIncreases: ['Rent increases', 'Each yearly increase approved (with the new rent) or skipped'],
  RentOffline: ['Rent billed outside', 'Rent periods marked as billed outside the app, with the reason'],
  Invoices: ['Invoices', 'What is owed: totals, paid and balance'],
  InvoiceItems: ['Invoice lines', 'The lines of each invoice: rent, electricity, charges, late fees'],
  Payments: ['Payments', 'Money received, each against an invoice'],
  Expenses: ['Expenses', 'Money spent on a property'],
  Maintenance: ['Repairs', 'Maintenance tickets'],
  Documents: ['Documents', 'Links to agreements, ID proofs and certificates'],
  Settings: ['Settings', 'Organisation settings'],
  Users: ['Team members', 'Who can sign in, and their role (passwords are never exported)'],
  ActivityLog: ['Audit log', 'Every change, with who and when']
};

/** A link column, and the name shown beside it. */
const LINKS = {
  property_id: ['Property ID', 'Property', 'properties'],
  unit_id: ['Unit ID', 'Unit', 'units'],
  tenant_id: ['Tenant ID', 'Tenant', 'tenants'],
  lease_id: ['Lease ID', 'Lease', 'leases']
};

const REMEMBER = 'vipm.export.choice';

/** A column name as a heading: the form's label where there is one. */
function headingFor(table, column) {
  const entity = Object.values(entities).find(e => e.table === table);
  const field = entity?.fields.find(f => f.key === column);
  if (field?.label) return field.label;
  if (column === 'id') return 'ID';
  const s = column.replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** An instant as the app's wall clock, yyyy-mm-dd hh:mm:ss. */
function wallClock(ms, timeZone) {
  try {
    return new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
                                             hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
      .format(new Date(ms));
  } catch (e) { return new Date(ms).toISOString().slice(0, 19).replace('T', ' ') + ' UTC'; }
}

/**
 * A value as a cell holds it: numbers stay numbers, the rest readable text.
 * Times arrive in the app's zone already, except the two kept as epoch
 * milliseconds (password changed, sessions revoked), which are put in it here.
 */
function cellOf(column, v, timeZone) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'number' && /_at$/.test(column) && v > 1e11) return wallClock(v, timeZone);
  if (typeof v === 'number') return v;
  const s = String(v);
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s) ? s.slice(0, 19).replace('T', ' ') : s;
}

/** One table as a tab: every column, and beside each link the name it points to. */
function tableSheet(table, rows, columns, names, timeZone) {
  const cols = [];
  for (const c of columns) {
    const link = LINKS[c];
    if (link) {
      cols.push({ label: link[0], value: r => cellOf(c, r[c], timeZone) });
      cols.push({ label: link[1], value: r => (r[c] ? names[link[2]][r[c]] || '' : '') });
    } else {
      cols.push({ label: headingFor(table, c), value: r => cellOf(c, r[c], timeZone) });
    }
  }
  return { name: TABS[table][0], columns: cols.map(c => c.label), rows: rows.map(r => cols.map(c => c.value(r))) };
}

/**
 * Every money movement on one sheet, oldest first: invoices raised (what was
 * charged), payments received, and expenses (what was spent). Drafts are
 * left out — nothing is owed on them; a void invoice is listed with no amount.
 */
export function transactionsSheet(t, names) {
  const invoiceOf = {};
  (t.Invoices || []).forEach(i => { invoiceOf[i.id] = i; });
  const order = { 'Invoice raised': 0, 'Payment received': 1, 'Paid from deposit': 1, Expense: 2, 'Deposit refund': 2 };
  const where = (row) => [names.properties[row.property_id] || '', names.units[row.unit_id] || '',
                          names.tenants[row.tenant_id] || ''];
  const list = [];
  for (const inv of t.Invoices || []) {
    if (inv.status === 'Draft') continue;
    const voided = inv.status === 'Void';
    const period = inv.period_start ? `${inv.period_start} to ${inv.period_end}` : '';
    list.push({ date: inv.issue_date || inv.due_date || '', kind: 'Invoice raised', ref: inv.id, at: where(inv),
                desc: [inv.type, period, voided ? 'Void' : `due ${inv.due_date || ''}`].filter(Boolean).join(' · '),
                charged: voided ? '' : Number(inv.total) || 0, received: '', spent: '' });
  }
  for (const p of t.Payments || []) {
    const inv = invoiceOf[p.invoice_id] || {};
    const fromDeposit = p.method === 'Deposit Adjustment';
    list.push({ date: p.payment_date || '', kind: fromDeposit ? 'Paid from deposit' : 'Payment received', ref: p.id,
                at: where({ ...p, unit_id: p.unit_id || inv.unit_id }),
                desc: [fromDeposit ? '' : p.method, p.reference, p.invoice_id ? 'for ' + p.invoice_id : ''].filter(Boolean).join(' · '),
                charged: '', received: Number(p.amount) || 0, spent: '' });
  }
  for (const e of t.Expenses || []) {
    const refund = e.category === 'Deposit Refund';
    list.push({ date: e.date || '', kind: refund ? 'Deposit refund' : 'Expense', ref: e.id, at: where(e),
                desc: [refund ? '' : e.category, e.vendor, e.description].filter(Boolean).join(' · '),
                charged: '', received: '', spent: Number(e.amount) || 0 });
  }
  list.sort((a, b) => String(a.date).localeCompare(String(b.date)) || order[a.kind] - order[b.kind] ||
                      String(a.ref).localeCompare(String(b.ref)));
  const total = (k) => Math.round(list.reduce((s, x) => s + (Number(x[k]) || 0), 0) * 100) / 100;
  const rows = list.map(x => [x.date, x.kind, x.ref, ...x.at, x.desc, x.charged, x.received, x.spent]);
  rows.push(['Total', '', '', '', '', '', '', total('charged'), total('received'), total('spent')]);
  return {
    name: 'Transactions',
    columns: ['Date', 'Kind', 'Reference', 'Property', 'Unit', 'Tenant', 'Description', 'Charged', 'Received', 'Spent'],
    rows, bold: [rows.length - 1]
  };
}

/** The first tab: when, by whom, what is in the file, and how to read it. */
function readMe(chosen, res, tabs) {
  const s = store.settings, user = config.user || {};
  const rows = [
    ['Organisation', s.org_name || ''],
    ['Exported on', String(res.exported_at || '').replace('T', ' ')],
    ['Exported by', user.name || user.phone || ''],
    ['Includes', chosen.length === CHOICES.length ? 'Everything' : chosen.map(c => c.label).join(', ')],
    [],
    ['Tab', 'Rows', 'What it holds'],
    ...tabs.map(t => [t.name, t.count, t.about]),
    [],
    ['Notes', `Amounts are in ${s.currency || 'INR'}. Dates are year-month-day; times are ${res.timezone || 'the app\'s'} time.`],
    ['', 'Every ID (TNT-…, INV-…) is the same as in the app; a name column beside a link says who or where it is.'],
    chosen.some(c => c.key === 'transactions')
      ? ['', '"Paid from deposit" rows settle an invoice with a deposit already received — leave them out to count cash.']
      : null,
    ['', 'Passwords are never exported.']
  ].filter(Boolean);
  return { name: 'Read me', columns: ['About this file', '', ''], rows, bold: [5] };
}

/** The file's name: what it holds and the day. */
function fileName(chosen) {
  const what = chosen.length === CHOICES.length ? 'all-data' : chosen.length === 1 ? chosen[0].key : 'data';
  return `vi-${what}-${isoDate()}.xlsx`;
}

/** The tables to ask the server for, for these choices. */
export function tablesFor(keys) {
  return [...new Set(CHOICES.filter(c => keys.includes(c.key)).flatMap(c => [...c.tables, ...(c.needs || [])]))];
}

/** The workbook's tabs for these choices, from exportData's answer: Read me first. */
export function buildSheets(keys, res) {
  const chosen = CHOICES.filter(c => keys.includes(c.key));
  const sheets = [];
  for (const c of chosen) {
    if (c.key === 'transactions') {
      const sh = transactionsSheet(res.tables, res.names);
      sheets.push({ ...sh, count: sh.rows.length - 1,
                    about: 'Every invoice raised, payment received and expense, by date, with totals' });
      continue;
    }
    for (const t of c.tables) {
      const sh = tableSheet(t, res.tables[t] || [], res.columns[t] || [], res.names, res.timezone);
      sheets.push({ ...sh, count: sh.rows.length, about: TABS[t][1] });
    }
  }
  return [readMe(chosen, res, sheets), ...sheets];
}

/** Fetch the chosen data and save it as one Excel file. */
export async function exportChoices(keys) {
  const chosen = CHOICES.filter(c => keys.includes(c.key));
  if (!chosen.length) throw new Error('Choose what to export.');
  const [res, { workbook }] = await Promise.all([
    api('exportData', { tables: tablesFor(keys) }),
    import('../components/xlsx.js')
  ]);
  const sheets = buildSheets(keys, res);
  const name = fileName(chosen);
  downloadBlob(name, workbook(sheets));
  return { name, tabs: sheets.length - 1 };
}

/** The dialog: tick what to export, or everything. */
export function openExportDialog() {
  let saved = [];
  try { saved = [].concat(JSON.parse(localStorage.getItem(REMEMBER) || '[]')); } catch (e) { saved = []; }
  saved = saved.filter(k => CHOICES.some(c => c.key === k));   // a choice since renamed is forgotten
  const start = new Set(saved.length ? saved : CHOICES.map(c => c.key));
  const boxes = {};
  const all = el('input', { type: 'checkbox' });
  const error = el('p', { class: 'form-error', hidden: true });

  const groups = [...new Set(CHOICES.map(c => c.group))].map(g => el('div', { class: 'export-group' }, [
    el('h4', { text: g }),
    ...CHOICES.filter(c => c.group === g).map(c => {
      const box = el('input', { type: 'checkbox', checked: start.has(c.key) || null, value: c.key, onChange: sync });
      boxes[c.key] = box;
      return el('label', { class: 'check-row' }, [box, el('span', {}, [
        el('strong', { text: c.label }), c.help ? el('small', { class: 'muted block', text: c.help }) : null
      ])]);
    })
  ]));

  let primary = null;
  function picked() { return CHOICES.filter(c => boxes[c.key].checked).map(c => c.key); }
  function sync() {
    const n = picked().length;
    all.checked = n === CHOICES.length;
    all.indeterminate = n > 0 && n < CHOICES.length;
    if (primary) {
      primary.textContent = n === CHOICES.length ? 'Export all' : `Export (${n})`;
      primary.disabled = n === 0;
    }
  }
  all.addEventListener('change', () => {
    CHOICES.forEach(c => { boxes[c.key].checked = all.checked; });
    sync();
  });

  const { sheet } = modal({
    title: 'Export data',
    width: 640,
    body: el('div', { class: 'export-dialog' }, [
      error,
      el('p', { class: 'muted', text: 'One Excel file with a tab for each choice. It opens in Excel, and in Google Sheets ' +
                                      'when uploaded to Drive. Passwords are never included.' }),
      el('label', { class: 'check-row export-all' }, [all, el('strong', { text: 'Everything' })]),
      el('div', { class: 'export-groups' }, groups)
    ]),
    actions: [
      { label: 'Cancel' },
      { label: 'Export all', variant: 'btn-primary', onClick: async (e, close) => {
        const keys = picked();
        const btn = e.currentTarget;
        const label = btn.textContent;
        error.hidden = true;
        btn.disabled = true; btn.textContent = 'Preparing…';
        try {
          localStorage.setItem(REMEMBER, JSON.stringify(keys));
          const out = await exportChoices(keys);
          toast(`Saved ${out.name}`, 'ok');
          close();
        } catch (err) {
          btn.disabled = false; btn.textContent = label;
          error.hidden = false; error.textContent = err.message;
        }
      } }
    ]
  });
  primary = sheet.querySelector('.modal-foot .btn-primary');
  sync();
}
