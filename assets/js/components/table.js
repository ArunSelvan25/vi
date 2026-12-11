import { el, icon, money, num, date, badge, debounce, downloadCsv, emptyState, isoDate, safeUrl, toast, personAvatar } from '../ui.js';
import { store } from '../store.js';
import { entities, tableFields } from '../schema.js';
import { DETAIL_ENTITIES, ref, copyable } from './detail.js';

const PAGE_SIZE = 25;
/** The collections with a quick view (components/quickview.js). */
const QUICK = new Set(['properties', 'units', 'tenants', 'leases', 'invoices', 'payments', 'expenses', 'maintenance', 'documents']);

/** Render one cell according to its schema field type. */
export function cellValue(field, row) {
  const raw = row[field.key];
  if (field.type === 'ref') {
    return field.short ? store.shortLabel(field.optionsFrom, raw)
                       : store.label(field.optionsFrom, raw);
  }
  if (field.type === 'money') return money(raw);
  if (field.type === 'date') return date(raw);
  if (field.type === 'number') return raw === '' || raw === undefined ? '—' : num(raw);
  return raw === '' || raw === null || raw === undefined ? '—' : String(raw);
}

/**
 * What a cell shows on screen: its text, or for a link field an actual link.
 * Documents are stored as links precisely so they can be opened, but the list
 * only printed the address. Anything that is not http(s) stays plain text, so
 * a `javascript:` value typed into a record can never become clickable.
 *
 * A reference to another record links to that record's page (with a hover
 * card), and identifiers people read out or paste elsewhere — ids, phone
 * numbers, emails — carry a copy button.
 */
function cellContent(entity, field, row) {
  const raw = row[field.key];
  if (field.type === 'url') {
    const href = safeUrl(raw);
    if (href) {
      return el('a', { href, target: '_blank', rel: 'noopener noreferrer', class: 'link',
                       onClick: (e) => e.stopPropagation() }, ['Open ↗']);
    }
  }
  if (raw === '' || raw === null || raw === undefined) return cellValue(field, row);
  if (field.type === 'ref' && DETAIL_ENTITIES.has(field.optionsFrom)) {
    // a person is shown with their avatar, as on the cards
    const person = (node) => field.optionsFrom === 'tenants'
      ? el('span', { class: 'cell-who' }, [personAvatar(store.label('tenants', raw)), node]) : node;
    // a lease's primary tenant, with a count of everyone else living there
    const others = field.occupants ? store.currentOccupants(row).length : 0;
    if (others) {
      return person(el('span', { class: 'ref-with-more' }, [
        ref(field.optionsFrom, raw, { short: field.short }),
        el('span', { class: 'occ-more', title: store.occupantNames(row).join(', ') }, [' +' + others])
      ]));
    }
    return person(ref(field.optionsFrom, raw, { short: field.short }));
  }
  if (entity === 'tenants' && field.key === 'full_name') {
    return el('span', { class: 'cell-who' }, [personAvatar(raw), el('span', { text: String(raw) })]);
  }
  if (field.key === 'id' && DETAIL_ENTITIES.has(entity)) {
    return copyable(raw, { label: entities[entity].singular + ' ID', mono: true, compact: true });
  }
  if (field.type === 'email' || field.type === 'tel') {
    return copyable(raw, { label: field.type === 'email' ? 'Email' : 'Phone', compact: true });
  }
  return cellValue(field, row);
}

function isStatusField(field) {
  return field.key === 'status' || field.key === 'priority';
}

/**
 * Generic sortable / searchable / filterable table with paging, CSV export
 * and row actions. Used by every list view.
 *
 * Two ways to fill it:
 *   rows     the rows themselves — for the small tables the browser keeps
 *   source   { scope, preset, filters } — the server searches, filters, sorts
 *            and pages (store.page), and the table only ever holds one page.
 *            An export asks for every matching row.
 *
 * @param add      { label, onClick } — the way to add a row here, e.g. "Add
 *                 document" on a lease's Documents tab: a button in the toolbar,
 *                 and again in the empty state
 * @param onTotal called with the number of matching rows after each load
 * @param searchText search text to open with, as a global search's "See all" asks
 * @param cardTail optional node shown after the last card (e.g. an add tile)
 * @param quick optional pills that narrow the rows shown: [{ key, label, test(row) }]
 *   (lists the browser keeps only; a display filter, like the search box)
 * @param card optional: draws one row as a card. The list then offers Cards
 *   and Table views (remembered per list); the table is still built either way.
 */
export function dataTable({
  entity,
  rows,
  source,
  columns,
  onRowClick,
  actions = [],
  emptyMessage = 'Nothing here yet.',
  filters = [],
  exportName,
  onTotal,
  searchText = '',
  add = null,
  card = null,
  quick = null,
  cardTail = null
}) {
  const def = entities[entity];
  const cols = columns || tableFields(entity);
  // every list of records gets a quick look at one, in a drawer, first in its row
  const rowActions = QUICK.has(entity)
    ? [{ label: 'Quick view', icon: 'eye',
         onClick: (row) => import('./quickview.js').then(m => m.openQuickView(entity, row)) }, ...actions]
    : actions;
  const remote = !!source;
  const state = { q: String(searchText || '').trim().toLowerCase(), sort: null, dir: 1, page: 1, facets: {}, quick: '' };

  const host = el('div', { class: 'table-wrap' + (remote ? ' is-remote' : '') });
  const searchInput = el('input', {
    class: 'input search-input', type: 'search', placeholder: `Search ${def.title.toLowerCase()}…`,
    value: String(searchText || '').trim(), 'aria-label': `Search ${def.title.toLowerCase()}`,
    onInput: debounce(e => { state.q = e.target.value.trim().toLowerCase(); state.page = 1; draw(); }, remote ? 300 : 200)
  });

  const facetBar = el('div', { class: 'facets' });
  for (const f of filters) {
    const select = el('select', {
      class: 'input select-sm',
      onChange: e => { state.facets[f.key] = e.target.value; state.page = 1; draw(); }
    }, [el('option', { value: '', text: f.label })]);
    for (const o of f.options) select.append(el('option', { value: o, text: o }));
    facetBar.append(select);
  }

  const exportBtn = el('button', {
    class: 'btn btn-ghost btn-sm', type: 'button', title: 'Export matching rows to CSV',
    onClick: async () => {
      const name = (exportName || def.title.toLowerCase()) + '-' + isoDate() + '.csv';
      const columnsOut = cols.map(c => ({ label: c.label, value: r => cellValue(c, r) }));
      if (!remote) { downloadCsv(name, filtered(), columnsOut); return; }
      exportBtn.disabled = true;
      try { downloadCsv(name, await store.everything(entity, query()), columnsOut); }
      catch (err) { toast(err.message, 'danger'); }
      finally { exportBtn.disabled = false; }
    }
  }, [icon('download', 15), ' CSV']);

  const addBtn = () => el('button', { class: 'btn btn-primary btn-sm', type: 'button', onClick: add.onClick },
                         [icon('plus', 15), ' ' + add.label]);
  // the pills: All, then each narrowing with how many rows it would leave
  const quickBar = quick && !remote && quick.length ? el('div', { class: 'tabs quick-filters', role: 'tablist', 'aria-label': 'Show' }) : null;
  if (quickBar) {
    const pills = [{ key: '', label: 'All', test: () => true }, ...quick];
    for (const q of pills) {
      quickBar.append(el('button', {
        type: 'button', class: 'tab', role: 'tab', 'aria-selected': String(state.quick === q.key), dataset: { quick: q.key },
        onClick: () => {
          state.quick = q.key; state.page = 1;
          for (const b of quickBar.children) b.setAttribute('aria-selected', String(b.dataset.quick === q.key));
          draw();
        }
      }, [q.label, el('span', { class: 'tab-count', text: String(rows.filter(q.test).length) })]));
    }
  }
  const toolbar = el('div', { class: 'table-toolbar' }, [
    el('div', { class: 'search-box' }, [icon('search', 16), searchInput]),
    quickBar,
    facetBar,
    exportBtn,
    add ? addBtn() : null
  ]);

  // cards or table: a display choice only, kept on this device per list
  const viewKey = 'vipm.view.' + entity;
  let view = 'table';
  if (card) {
    try { view = localStorage.getItem(viewKey) === 'table' ? 'table' : 'cards'; } catch (e) { view = 'cards'; }
    const seg = el('div', { class: 'view-toggle', role: 'group', 'aria-label': 'Show as' });
    const choose = (v) => {
      view = v;
      try { localStorage.setItem(viewKey, v); } catch (e) { /* private mode: not remembered */ }
      host.classList.toggle('as-cards', v === 'cards');
      for (const b of seg.children) b.setAttribute('aria-pressed', String(b.dataset.view === v));
    };
    for (const [v, ic, label] of [['cards', 'grid', 'Cards'], ['table', 'menu', 'Table']]) {
      seg.append(el('button', { type: 'button', class: 'view-toggle-btn', title: label, 'aria-label': label,
                                dataset: { view: v }, 'aria-pressed': String(view === v), onClick: () => choose(v) },
                    [icon(ic, 16)]));
    }
    toolbar.insertBefore(seg, exportBtn);
    host.classList.add('has-cards');
    host.classList.toggle('as-cards', view === 'cards');
  }
  const cardGrid = card ? el('div', { class: 'card-grid cards-' + entity, role: 'list' }) : null;

  const tableEl = el('table', { class: 'data-table' });
  const info = el('div', { class: 'table-info' });
  const pager = el('div', { class: 'pager' });
  // Kept out of the scrolling area on purpose. As a cell inside the table it
  // was centred across the full width of the columns, which on a phone put it
  // off to one side of the screen instead of in front of the reader.
  const emptyHost = el('div', { class: 'table-empty' });
  const scrollEl = el('div', { class: 'table-scroll' }, [tableEl]);

  host.append(toolbar, scrollEl, ...(cardGrid ? [cardGrid] : []), emptyHost,
              el('div', { class: 'table-foot' }, [info, pager]));

  const narrowed = () => !!state.q || !!state.quick || Object.values(state.facets).some(Boolean);

  /** What the server is asked for: the table's own limits, then the reader's. */
  function query() {
    const facets = Object.fromEntries(Object.entries(state.facets).filter(([, v]) => v));
    return {
      scope: source.scope, preset: source.preset,
      filters: { ...(source.filters || {}), ...facets },
      q: state.q, sort: state.sort || undefined, dir: state.dir === 1 ? 'asc' : 'desc'
    };
  }

  function filtered() {
    let out = rows.slice();
    if (state.q) {
      const keys = def.search || cols.map(c => c.key);
      // a lease is found by the name of anyone living on it, not only the primary tenant
      const occupantsIn = cols.some(c => c.occupants);
      out = out.filter(r =>
        keys.some(k => String(r[k] ?? '').toLowerCase().includes(state.q)) ||
        cols.some(c => cellValue(c, r).toLowerCase().includes(state.q)) ||
        (occupantsIn && store.occupantNames(r).some(n => n.toLowerCase().includes(state.q)))
      );
    }
    for (const [k, v] of Object.entries(state.facets)) {
      if (v) out = out.filter(r => String(r[k]) === v);
    }
    const pill = state.quick && quick ? quick.find(q => q.key === state.quick) : null;
    if (pill) out = out.filter(pill.test);
    if (state.sort) {
      const field = cols.find(c => c.key === state.sort);
      out.sort((a, b) => {
        const av = a[state.sort], bv = b[state.sort];
        if (field && (field.type === 'money' || field.type === 'number')) {
          return ((Number(av) || 0) - (Number(bv) || 0)) * state.dir;
        }
        return String(av ?? '').localeCompare(String(bv ?? ''), undefined, { numeric: true }) * state.dir;
      });
    }
    return out;
  }

  // a newer request supersedes one still in flight
  let requestNo = 0;

  function draw() {
    if (!remote) {
      const all = filtered();
      const pages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
      state.page = Math.min(state.page, pages);
      render(all.slice((state.page - 1) * PAGE_SIZE, state.page * PAGE_SIZE), all.length);
      return;
    }
    const mine = ++requestNo;
    host.classList.add('is-loading');
    host.setAttribute('aria-busy', 'true');
    store.page(entity, { ...query(), page: state.page, pageSize: PAGE_SIZE })
      .then(res => {
        if (mine !== requestNo) return;
        state.page = res.page;
        render(res.rows, res.total);
        if (onTotal) onTotal(res.total, narrowed());
      })
      .catch(err => {
        if (mine !== requestNo) return;
        scrollEl.hidden = true;
        if (cardGrid) cardGrid.hidden = true;
        emptyHost.hidden = false;
        emptyHost.textContent = '';
        emptyHost.append(el('p', { class: 'form-error', text: 'Could not load ' + def.title.toLowerCase() + ': ' + err.message }));
        info.textContent = '';
      })
      .finally(() => {
        if (mine !== requestNo) return;
        host.classList.remove('is-loading');
        host.removeAttribute('aria-busy');
      });
  }

  /** Draw one page of rows, out of `total` that match. */
  function render(page, total) {
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

    tableEl.textContent = '';
    const head = el('tr');
    for (const c of cols) {
      const active = state.sort === c.key;
      head.append(el('th', {
        style: c.width ? `width:${c.width}px` : null,
        class: 'sortable' + (active ? ' sorted' : ''),
        onClick: () => {
          if (state.sort === c.key) state.dir *= -1; else { state.sort = c.key; state.dir = 1; }
          state.page = 1;
          draw();
        }
      }, [c.label, active ? (state.dir === 1 ? ' ▲' : ' ▼') : '']));
    }
    if (rowActions.length) head.append(el('th', { class: 'col-actions', text: '' }));
    tableEl.append(el('thead', {}, [head]));

    emptyHost.textContent = '';
    if (!total) {
      // Column headers over nothing are noise, and they are what forced the
      // sideways scrollbar on an empty table.
      scrollEl.hidden = true;
      if (cardGrid) cardGrid.hidden = true;
      emptyHost.hidden = false;
      const anyRows = remote ? narrowed() : rows.length;
      emptyHost.append(emptyState(anyRows ? 'No rows match your filters.' : emptyMessage,
                                  !anyRows && add ? addBtn() : null));
    } else {
      scrollEl.hidden = false;
      emptyHost.hidden = true;
      if (cardGrid) {
        cardGrid.hidden = false;
        cardGrid.textContent = '';
        page.forEach((row, i) => {
          const c = card(row);
          if (!c) return;
          c.setAttribute('role', 'listitem');
          c.style.setProperty('--i', String(Math.min(i, 12)));
          if (onRowClick) {
            c.tabIndex = 0;
            c.classList.add('clickable');
            c.addEventListener('click', (e) => { if (!e.target.closest('a, button')) onRowClick(row); });
            c.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === c) onRowClick(row); });
          }
          cardGrid.append(c);
        });
        const tail = cardTail && !narrowed() ? cardTail() : null;
        if (tail) cardGrid.append(tail);
      }
      const body = el('tbody');
      for (const row of page) {
        const tr = el('tr', {
          class: onRowClick ? 'clickable' : null,
          onClick: onRowClick ? (e) => { if (!e.target.closest('.row-actions')) onRowClick(row); } : null
        });
        for (const c of cols) {
          const content = isStatusField(c) ? badge(row[c.key]) : cellContent(entity, c, row);
          tr.append(el('td', { class: c.type === 'money' || c.type === 'number' ? 'num' : null,
                               title: typeof content === 'string' ? content : null },
                      [content]));
        }
        if (rowActions.length) {
          tr.append(el('td', { class: 'col-actions' }, [
            el('div', { class: 'row-actions' }, rowActions
              .filter(a => !a.visible || a.visible(row))
              .map(a => el('button', {
                class: 'icon-btn' + (a.danger ? ' danger' : ''), type: 'button', title: a.label,
                onClick: (e) => { e.stopPropagation(); a.onClick(row); }
              }, [icon(a.icon, 16)])))
          ]));
        }
        body.append(tr);
      }
      tableEl.append(body);
    }

    info.textContent = total
      ? `${(state.page - 1) * PAGE_SIZE + 1}–${Math.min(state.page * PAGE_SIZE, total)} of ${total}`
      : '0 rows';

    pager.textContent = '';
    if (pages > 1) {
      pager.append(
        el('button', { class: 'btn btn-ghost btn-sm', disabled: state.page === 1 || null,
                       onClick: () => { state.page--; draw(); } }, ['‹ Prev']),
        el('span', { class: 'pager-label', text: `Page ${state.page} / ${pages}` }),
        el('button', { class: 'btn btn-ghost btn-sm', disabled: state.page === pages || null,
                       onClick: () => { state.page++; draw(); } }, ['Next ›'])
      );
    }
  }

  if (remote) {
    // nothing to show until the first page arrives
    scrollEl.hidden = true;
    if (cardGrid) cardGrid.hidden = true;
    emptyHost.append(el('div', { class: 'loading' }, [el('div', { class: 'spinner' }), el('span', { text: 'Loading…' })]));
  }
  draw();
  return host;
}
