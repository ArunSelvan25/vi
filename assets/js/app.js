import { el, icon, toast, clear, skeletonDashboard } from './ui.js';
import { config } from './config.js';
import { api } from './api.js';
import { store } from './store.js';
import { start, navigate, parseHash } from './router.js';
import { crudView } from './views/crud.js';
import { dashboardView } from './views/dashboard.js';
import { billingView } from './views/billing.js';
import { leasesView } from './views/leases.js';
import { propertyDetail, unitDetail, tenantDetail } from './views/details.js';
import { leaseDetail, invoiceDetail, paymentDetail, recordDetail } from './views/records.js';
import { installHovercards } from './components/hovercard.js';
import { searchLauncher, installSearchShortcut } from './components/search.js';
import { reportsView } from './views/reports.js';
import { settingsView } from './views/settings.js';
import { setupView, loginView } from './views/onboarding.js';
import { registerServiceWorker } from './pwa.js';
import { propertyCard, propertiesBand, propertyQuick, propertiesSubtitle, propertyAddTile, tenantCard, tenantsSummary,
         tenantQuick, tenantsSubtitle, unitCard, unitQuick, unitsSubtitle } from './components/cards.js';

/**
 * Eight destinations, one flat list. Lists that belong together share an
 * entry and are linked from one another (crud.js listTabs): units and
 * documents with Properties, maintenance with Expenses, invoices and payments
 * in Billing. Every list and record keeps its own address, and lights up the
 * entry it lives under.
 */
const NAV = [
  { group: null, items: [
    { path: 'dashboard', label: 'Dashboard', icon: 'dashboard' },
    { path: 'properties', label: 'Properties', icon: 'building', also: ['units', 'documents'] },
    { path: 'tenants', label: 'Tenants', icon: 'users' },
    { path: 'leases', label: 'Leases', icon: 'file' },
    { path: 'billing', label: 'Billing', icon: 'receipt', also: ['invoices', 'payments'] },
    { path: 'expenses', label: 'Expenses', icon: 'wallet', also: ['maintenance'] },
    { path: 'reports', label: 'Reports', icon: 'chart' },
    { path: 'settings', label: 'Settings', icon: 'settings' }
  ]}
];

const PAGE_TITLES = {
  dashboard: 'Dashboard', properties: 'Properties', units: 'Units', tenants: 'Tenants',
  leases: 'Leases', billing: 'Billing', invoices: 'Invoices', payments: 'Payments', maintenance: 'Maintenance',
  expenses: 'Expenses', documents: 'Documents', reports: 'Reports', settings: 'Settings'
};

const root = document.getElementById('app');

// ── shell ───────────────────────────────────────────────────────────────────

function applyTheme() {
  document.documentElement.dataset.theme = config.theme;
}

/**
 * End the session on the server as well, so the token stops working now rather
 * than when it expires. Offline, or if the server is slow, the device is still
 * signed out; that token then lapses on its own.
 */
async function signOut() {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 5000);
  try { await api('logout', {}, { signal: ctl.signal }); } catch (e) { /* signed out locally regardless */ }
  clearTimeout(timer);
  config.clearSession();
  location.reload();
}

/**
 * The phone's bottom bar: the four places used most, and More for the rest
 * (it opens the same menu as the button in the top bar).
 */
const TABBAR = [
  { path: 'dashboard', label: 'Home', icon: 'dashboard' },
  { path: 'properties', label: 'Properties', icon: 'building', also: ['units', 'documents'] },
  { path: 'leases', label: 'Leases', icon: 'file' },
  { path: 'billing', label: 'Billing', icon: 'receipt', also: ['invoices', 'payments'] }
];

/** Slide the pill behind the chosen menu entry; on a phone the menu is a list and the pill hides. */
function placeNavInk() {
  const nav = layout?.querySelector('.nav');
  const ink = nav?.querySelector('.nav-ink');
  const on = nav?.querySelector('.nav-item.active');
  if (!ink) return;
  if (!on || !on.offsetWidth) { ink.style.opacity = '0'; return; }
  ink.style.opacity = '';
  ink.style.width = on.offsetWidth + 'px';
  ink.style.transform = `translateX(${on.offsetLeft}px)`;
}
window.addEventListener('resize', () => placeNavInk());

let closeUserMenu = null;

/** The signed-in person at the right of the top bar, with Sign out behind it. */
function userMenu(user) {
  const name = user.name || user.phone || '';
  const btn = el('button', { class: 'user-btn', type: 'button', title: 'Account', 'aria-haspopup': 'true', 'aria-expanded': 'false' }, [
    el('span', { class: 'avatar', text: (name || '?').slice(0, 1).toUpperCase() }),
    el('span', { class: 'user-btn-text' }, [el('strong', { text: name }), el('small', { text: user.role || '' })])
  ]);
  const close = () => {
    document.querySelector('.user-pop')?.remove();
    btn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true);
    closeUserMenu = null;
  };
  const outside = (e) => { if (!e.target.closest('.user-pop, .user-btn')) close(); };
  btn.addEventListener('click', () => {
    if (closeUserMenu) return close();
    const r = btn.getBoundingClientRect();
    const pop = el('div', { class: 'user-pop', role: 'menu', style: `top:${Math.round(r.bottom + 10)}px;right:${Math.round(innerWidth - r.right)}px` }, [
      el('div', { class: 'user-pop-head' }, [
        el('span', { class: 'avatar', text: (name || '?').slice(0, 1).toUpperCase() }),
        el('div', {}, [el('strong', { text: name }), el('small', { text: [user.role, user.phone].filter(Boolean).join(' · ') })])
      ]),
      el('a', { class: 'user-pop-item', role: 'menuitem', href: '#/settings', onClick: close }, [icon('settings', 16), el('span', { text: 'Settings' })]),
      el('button', { class: 'user-pop-item danger', role: 'menuitem', type: 'button', onClick: signOut }, [icon('logout', 16), el('span', { text: 'Sign out' })])
    ]);
    document.body.append(pop);
    btn.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', outside, true);
    closeUserMenu = close;
  });
  return btn;
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && closeUserMenu) closeUserMenu(); });
window.addEventListener('hashchange', () => closeUserMenu?.());

function shell() {
  const user = config.user || {};
  const sidebar = el('aside', { class: 'sidebar', id: 'sidebar' }, [
    el('div', { class: 'brand' }, [
      icon('building', 22),
      el('span', { text: store.settings.org_name || 'Property Manager' })
    ]),
    el('nav', { class: 'nav', 'aria-label': 'Main' }, [el('span', { class: 'nav-ink', 'aria-hidden': 'true' }), ...NAV.map(group =>
      el('div', { class: 'nav-group' }, [
        group.group ? el('div', { class: 'nav-group-label', text: group.group }) : null,
        ...group.items.map(item =>
          el('a', {
            class: 'nav-item', href: '#/' + item.path,
            dataset: { path: item.path, also: (item.also || []).join(' ') },
            onClick: () => document.body.classList.remove('nav-open')
          }, [icon(item.icon, 17), el('span', { text: item.label })])
        )
      ])
    )]),
    el('div', { class: 'sidebar-foot' }, [
      el('div', { class: 'user-chip' }, [
        el('div', { class: 'avatar', text: (user.name || user.phone || '?').slice(0, 1).toUpperCase() }),
        el('div', {}, [
          el('strong', { text: user.name || user.phone }),
          el('small', { class: 'muted', text: user.role })
        ])
      ]),
      el('button', {
        class: 'icon-btn', title: 'Sign out',
        onClick: signOut
      }, [icon('logout', 18)])
    ])
  ]);

  // On a wide screen the menu sits in this bar as a row of pills; on a phone the
  // same menu becomes the drawer the first button opens.
  const topbar = el('header', {
    class: 'topbar',
    // with the drawer open, the dimmed strip of the bar closes it like the rest of the dimming
    onClick: (e) => { if (e.target === e.currentTarget && document.body.classList.contains('nav-open')) document.body.classList.remove('nav-open'); }
  }, [
    el('button', {
      class: 'icon-btn only-mobile', title: 'Menu',
      onClick: () => document.body.classList.toggle('nav-open')
    }, [icon('menu', 20)]),
    sidebar,
    el('span', { class: 'topbar-title', id: 'page-title', 'aria-hidden': 'true' }),
    el('div', { class: 'topbar-spacer' }),
    searchLauncher(),
    el('button', {
      class: 'icon-btn', title: 'Refresh data',
      onClick: async (e) => {
        const btn = e.currentTarget;
        btn.classList.add('spinning');
        try { await store.refresh(); render(); toast('Data refreshed', 'ok'); }
        catch (err) { toast(err.message, 'danger'); }
        finally { btn.classList.remove('spinning'); }
      }
    }, [icon('refresh', 18)]),
    el('button', {
      class: 'icon-btn', title: 'Toggle theme',
      onClick: () => {
        config.theme = config.theme === 'dark' ? 'light' : 'dark';
        applyTheme();
        render();
      }
    }, [icon(config.theme === 'dark' ? 'sun' : 'moon', 18)]),
    userMenu(user)
  ]);

  const tabbar = el('nav', { class: 'tabbar', 'aria-label': 'Quick menu' }, [
    ...TABBAR.map(item => el('a', {
      class: 'tabbar-item', href: '#/' + item.path,
      dataset: { path: item.path, also: (item.also || []).join(' ') }
    }, [icon(item.icon, 20), el('span', { text: item.label })])),
    el('button', { class: 'tabbar-item', type: 'button', onClick: () => document.body.classList.toggle('nav-open') },
       [icon('grid', 20), el('span', { text: 'More' })])
  ]);

  const main = el('main', { class: 'main', id: 'main' });
  return el('div', { class: 'layout' }, [
    el('div', { class: 'content' }, [topbar, main]),
    tabbar,
    el('div', { class: 'nav-scrim', onClick: () => document.body.classList.remove('nav-open') })
  ]);
}

let layout = null;

function render() {
  const ctx = parseHash();
  if (!layout || !layout.isConnected) {
    clear(root);
    layout = shell();
    root.append(layout);
  }
  for (const a of layout.querySelectorAll('.nav-item, .tabbar-item[href]')) {
    const active = a.dataset.path === ctx.path || (a.dataset.also || '').split(' ').includes(ctx.path);
    a.classList.toggle('active', active);
    if (active) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  requestAnimationFrame(placeNavInk);
  const main = layout.querySelector('#main');
  clear(main);
  const handler = routeHandler(ctx.path);
  try {
    main.append(handler ? handler(ctx) : notFoundView(ctx));
  } catch (err) {
    console.error(err);
    main.append(el('div', { class: 'view' }, [
      el('h1', { text: 'Something went wrong' }),
      el('pre', { class: 'error-box', text: err.message })
    ]));
  }
  main.scrollTop = 0;
  settle();
}

/**
 * Title the page and watch its heading. Runs again when a page that waited
 * for its data arrives (`view:ready`), since only then does it have a heading.
 */
function settle() {
  if (!layout || !layout.isConnected) return;
  const ctx = parseHash();
  const main = layout.querySelector('#main');
  const titleEl = layout.querySelector('#page-title');
  // a record's page is titled by the record, not by the list it belongs to
  const recordTitle = ctx.id ? main.querySelector('.detail-head h1')?.textContent : '';
  if (titleEl) titleEl.textContent = recordTitle || PAGE_TITLES[ctx.path] || '';
  watchHeading(main, titleEl);
  document.title = (recordTitle || PAGE_TITLES[ctx.path] || 'Not found') + ' · ' +
    (store.settings.org_name || 'Property Manager');
}
document.addEventListener('view:ready', settle);

let headingObserver = null;

/**
 * Reveal the sticky topbar title only once the page's own <h1> has scrolled
 * away, so the page name is never rendered twice on screen at the same time.
 */
function watchHeading(main, titleEl) {
  headingObserver?.disconnect();
  if (!titleEl) return;
  const heading = main.querySelector('.view-head h1, .view h1');
  if (!heading || !('IntersectionObserver' in window)) {
    titleEl.classList.add('visible');
    return;
  }
  titleEl.classList.remove('visible');
  headingObserver = new IntersectionObserver(
    ([entry]) => titleEl.classList.toggle('visible', !entry.isIntersecting),
    { rootMargin: `-${56}px 0px 0px 0px`, threshold: 0 }
  );
  headingObserver.observe(heading);
}

/**
 * A list, or with an id one record's own page. Every list row opens the
 * record's page, and every page links onward to the records around it.
 */
/**
 * A list that has moved: send the address on to where it lives now, replacing
 * the old one in history so Back does not bounce straight here again.
 */
function moved(to) {
  navigate(to, { replace: true });
  return el('div', { class: 'view' });
}

function listOrDetail(list, detail) {
  return (ctx) => (ctx.id ? detail(ctx.id, ctx) : list(ctx));
}

function routeHandler(path) {
  const open = (entity) => (row) => navigate(entity + '/' + encodeURIComponent(row.id));
  const handlers = {
    dashboard: dashboardView,
    properties: listOrDetail((ctx) => crudView('properties', { searchText: ctx.query.q, onRowClick: open('properties'), card: propertyCard,
      subtitle: propertiesSubtitle, headExtra: propertiesBand, quick: propertyQuick, cardTail: propertyAddTile }), propertyDetail),
    units: listOrDetail((ctx) => crudView('units', { searchText: ctx.query.q, filterKeys: ['status', 'furnishing'],
                                                  onRowClick: open('units'), card: unitCard, quick: unitQuick, subtitle: unitsSubtitle }),
                        unitDetail),
    tenants: listOrDetail((ctx) => crudView('tenants', { searchText: ctx.query.q, onRowClick: open('tenants'), card: tenantCard,
      subtitle: tenantsSubtitle, headExtra: tenantsSummary, quick: tenantQuick }), tenantDetail),
    leases: listOrDetail(leasesView, leaseDetail),
    billing: billingView,
    // the old list addresses still work: they open the matching Billing tab
    invoices: listOrDetail(() => moved('billing'), invoiceDetail),
    payments: listOrDetail(() => moved('billing?tab=payments'), paymentDetail),
    maintenance: listOrDetail((ctx) => crudView('maintenance', { searchText: ctx.query.q, filterKeys: ['status', 'priority', 'category'],
      onRowClick: open('maintenance') }), (id) => recordDetail('maintenance', id)),
    expenses: listOrDetail((ctx) => crudView('expenses', { searchText: ctx.query.q, filterKeys: ['category'],
                                                        onRowClick: open('expenses') }),
                           (id) => recordDetail('expenses', id)),
    documents: listOrDetail((ctx) => crudView('documents', { searchText: ctx.query.q, filterKeys: ['category', 'entity_type'],
      onRowClick: open('documents') }), (id) => recordDetail('documents', id)),
    reports: reportsView,
    settings: settingsView
  };
  return handlers[path] || null;
}

function notFoundView() {
  return el('div', { class: 'view' }, [
    el('h1', { text: 'Page not found' }),
    el('button', { class: 'btn btn-primary', onClick: () => navigate('dashboard') }, ['Go to dashboard'])
  ]);
}

// ── boot ────────────────────────────────────────────────────────────────────

function showScreen(node) { clear(root); layout = null; root.append(node); }

/**
 * @param snapshot all the data, when sign-in already returned it. Only ever
 *   the one from this sign-in: a store left over from an earlier session is
 *   never reused, because the next account may be allowed to see less.
 */
async function boot(snapshot) {
  applyTheme();

  if (!config.apiUrl) {
    showScreen(setupView(() => boot()));
    return;
  }
  if (!config.token) {
    showScreen(loginView((snap) => boot(snap)));
    return;
  }

  // Show the app chrome with skeleton content rather than a bare spinner, so
  // the layout does not jump once the data lands.
  clear(root);
  layout = shell();
  root.append(layout);
  const mainEl = layout.querySelector('#main');
  mainEl.append(skeletonDashboard());

  try {
    if (snapshot && Array.isArray(snapshot.properties)) store.apply(snapshot);
    else await store.load();
  } catch (err) {
    if (err.code === 'AUTH_REQUIRED') { showScreen(loginView((snap) => boot(snap))); return; }
    showScreen(el('div', { class: 'auth-screen' }, [
      el('div', { class: 'auth-card' }, [
        el('h2', { text: 'Could not load data' }),
        el('p', { class: 'form-error', text: err.message }),
        el('button', { class: 'btn btn-primary btn-block', onClick: () => boot() }, ['Try again']),
        el('button', { class: 'link-btn', onClick: () => { config.apiUrl = null; config.clearSession(); location.reload(); } },
          ['Connect a different database'])
      ])
    ]));
    return;
  }

  if (!location.hash) navigate('dashboard', { replace: true });
  layout = null;
  start(() => render());
}

registerServiceWorker();
installHovercards();
installSearchShortcut();
boot();
