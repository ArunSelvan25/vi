import { store } from './store.js';

/**
 * Optional parts of the app. Each can be switched off in Settings, and when it
 * is off its fields, columns, panels and menu entries are not shown. Nothing is
 * deleted and no rule changes: a switch only decides what is on screen.
 *
 * A switch is the setting `feature_<key>` ('true' / 'false'). Until someone
 * sets it, it is worked out from the data: on where the feature is already in
 * use, off where it never has been. `inUse` answers that; a feature whose
 * records are not kept in the browser (tickets, documents) cannot be checked
 * that way and starts on, since hiding records that exist is the worse mistake.
 */
export const FEATURES = [
  { key: 'gst', label: 'GST',
    help: 'GST rates on leases and invoice lines, GSTIN fields and tax invoices.',
    inUse: () => !!String(store.settings.gstin || '').trim() || Number(store.settings.default_gst_rate) > 0 ||
                 store.leases.some(l => Number(l.gst_rate) > 0) || store.tenants.some(t => String(t.gstin || '').trim()) },
  { key: 'split_bills', label: 'Split bills between co-tenants',
    help: 'One invoice per person for their share of the rent.',
    inUse: () => store.leases.some(l => l.split_bills === true) },
  { key: 'late_fees', label: 'Late fees',
    help: 'A late fee and grace days on each lease, offered when rent is overdue.',
    inUse: () => Number(store.settings.default_late_fee) > 0 || store.leases.some(l => Number(l.late_fee) > 0) },
  { key: 'frequency', label: 'Quarterly, half-yearly and yearly billing',
    help: 'When off, every new lease is billed monthly.',
    inUse: () => store.leases.some(l => l.frequency && l.frequency !== 'Monthly') },
  { key: 'maintenance', label: 'Maintenance tickets',
    help: 'Repair tickets with priority, vendor and cost.',
    inUse: () => true },
  { key: 'documents', label: 'Documents',
    help: 'Links to agreements, ID proofs and certificates, with expiry alerts.',
    inUse: () => true }
];

const byKey = new Map(FEATURES.map(f => [f.key, f]));

/** Whether an optional part of the app is shown. An unknown key is always on. */
export function feature(key) {
  const def = byKey.get(key);
  if (!def) return true;
  const set = String(store.settings['feature_' + key] ?? '').toLowerCase();
  if (set === 'true') return true;
  if (set === 'false') return false;
  try { return !!def.inUse(); } catch (e) { return true; }
}

/** Keeps only the fields (or anything else carrying `feature`) whose feature is on. */
export function featured(list) {
  return list.filter(x => !x.feature || feature(x.feature));
}
