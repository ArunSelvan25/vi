import { el, icon, confirmDialog, toast } from '../ui.js';
import { store, REMOTE } from '../store.js';
import { entities, tableFields, fieldByKey } from '../schema.js';
import { dataTable } from '../components/table.js';
import { openEntityForm } from '../components/form.js';
import { feature } from '../features.js';

/**
 * Lists that share one menu entry, as links between them: units and documents
 * sit with Properties, maintenance with Expenses. Each keeps its own address.
 */
export const LIST_GROUPS = {
  properties: [{ path: 'properties', label: 'Properties' }, { path: 'units', label: 'Units' },
               { path: 'documents', label: 'Documents', feature: 'documents' }],
  expenses: [{ path: 'expenses', label: 'Expenses' }, { path: 'maintenance', label: 'Maintenance', feature: 'maintenance' }]
};

/** The links for the group a list belongs to, or null when it stands alone. */
export function listTabs(current) {
  const group = Object.values(LIST_GROUPS).find(g => g.some(x => x.path === current));
  if (!group) return null;
  const shown = group.filter(x => x.path === current || !x.feature || feature(x.feature));
  if (shown.length < 2) return null;
  return el('nav', { class: 'list-tabs', 'aria-label': 'Related lists' }, shown.map(x =>
    el('a', { class: 'list-tab', href: '#/' + x.path, 'aria-current': x.path === current ? 'page' : null, text: x.label })));
}

/** "status" → "statuses", "category" → "categories", "type" → "types". */
function pluralise(word) {
  if (/(s|x|z|ch|sh)$/i.test(word)) return word + 'es';
  if (/[^aeiou]y$/i.test(word)) return word.slice(0, -1) + 'ies';
  return word + 's';
}

/**
 * Builds a standard list view for any entity in the schema. Specialised views
 * (invoices, tenants) reuse this and pass extra row actions.
 */
export function crudView(entity, {
  extraActions = [], onRowClick, columns, filterKeys = ['status'], headerActions = [],
  openForm, canDelete, searchText, card, quick, headExtra, subtitle, cardTail
} = {}) {
  // entities with a richer editor (invoices and their line items) supply their own
  const open = openForm || ((row, opts) => openEntityForm(entity, row, opts));
  const def = entities[entity];
  const wrap = el('div', { class: 'view' });

  const filters = filterKeys
    .map(key => {
      const f = fieldByKey(entity, key);
      return f && f.options
        ? { key, label: 'All ' + pluralise(f.label.toLowerCase()), options: f.options }
        : null;
    })
    .filter(Boolean);

  const actions = [
    ...extraActions,
    {
      label: 'Edit', icon: 'edit',
      visible: () => store.can('manager'),
      onClick: (row) => open(row, { onSaved: () => rerender() })
    },
    {
      label: 'Delete', icon: 'trash', danger: true,
      visible: (row) => store.can('admin') && (!canDelete || canDelete(row)),
      onClick: async (row) => {
        const ok = await confirmDialog({
          title: `Delete ${def.singular.toLowerCase()} ${row.id}?`,
          message: 'This removes the record permanently. Linked records are not deleted.',
          confirmLabel: 'Delete'
        });
        if (!ok) return;
        try { await store.remove(entity, row.id); toast(`${def.singular} deleted`, 'ok'); rerender(); }
        catch (err) { toast(err.message, 'danger'); }
      }
    }
  ];

  // a growing table is paged by the server, which says how many rows it has
  const remote = REMOTE.has(entity);
  const countText = (n) => n === null ? '' : `${n} record${n === 1 ? '' : 's'}`;

  function rerender() {
    wrap.textContent = '';
    const recordCount = remote ? null : store[entity].length;
    const sub = el('p', { class: 'muted', text: subtitle ? subtitle() : countText(recordCount) });
    // shown once the first page (unfiltered) says how many there are
    const onTotal = (total, narrowed) => {
      if (narrowed || subtitle) return;
      sub.textContent = countText(total);
    };

    // append() would write a missing node out as the word "null"
    const related = listTabs(entity);
    if (related) wrap.append(related);
    wrap.append(
      el('div', { class: 'view-head' }, [
        el('div', {}, [
          el('h1', { text: def.title }),
          sub
        ]),
        el('div', { class: 'head-actions' }, [
          ...headerActions,
          store.can('manager')
            ? el('button', {
                class: 'btn btn-primary',
                onClick: () => open(null, { onSaved: () => rerender() })
              }, [icon('plus', 16), ' New ' + def.singular.toLowerCase()])
            : null
        ])
      ]),
      ...[].concat(headExtra ? headExtra() : []).filter(Boolean),
      dataTable({
        entity,
        ...(remote ? { source: {}, onTotal } : { rows: store[entity] }),
        columns: columns || tableFields(entity),
        filters,
        actions,
        onRowClick,
        searchText,
        card,
        cardTail: cardTail ? () => cardTail(() => open(null, { onSaved: () => rerender() })) : null,
        quick: typeof quick === 'function' ? quick() : quick,
        emptyMessage: `No ${def.title.toLowerCase()} yet. Create the first one to get started.`
      })
    );
  }

  rerender();
  return wrap;
}
