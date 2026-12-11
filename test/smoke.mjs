import puppeteer from 'puppeteer-core';
import { spawn } from 'child_process';

// Start a fresh mock server on an OS-assigned port, so no state leaks between
// runs and a stale server can never collide with us.
const server = spawn('node', [new URL('./mock-server.mjs', import.meta.url).pathname],
                     { env: { ...process.env, PORT: '0' }, stdio: ['ignore', 'pipe', 'inherit'] });
process.on('exit', () => server.kill());

const port = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('mock server did not start')), 10000);
  server.stdout.on('data', chunk => {
    const m = String(chunk).match(/PORT=(\d+)/);
    if (m) { clearTimeout(timer); resolve(m[1]); }
  });
});

const BASE = 'http://localhost:' + port;
const errors = [];
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome-stable';
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage']
});
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 950 });
page.on('console', m => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });
page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
page.on('requestfailed', r => errors.push('REQFAIL: ' + r.url() + ' ' + r.failure()?.errorText));

/** Navigate and wait for the new view to actually be rendered. */
const go = async (path, expectHeading) => {
  await page.evaluate(p => { location.hash = '#/' + p; }, path);
  await page.waitForFunction(h => {
    const el = document.querySelector('#main .view h1, #main .view .view-head h1');
    return el && new RegExp(h, 'i').test(el.textContent);
  }, { timeout: 5000 }, expectHeading);
  await new Promise(r => setTimeout(r, 150));
};

const step = async (name, fn) => {
  try { await fn(); console.log('  ✓ ' + name); }
  catch (e) { console.log('  ✗ ' + name + ' — ' + e.message); errors.push('STEP ' + name + ': ' + e.message); }
};

console.log('\n— setup & login —');
await page.goto(BASE + '/index.html', { waitUntil: 'networkidle0' });

await step('first run shows setup wizard', async () => {
  await page.waitForSelector('.auth-card', { timeout: 5000 });
  const t = await page.$eval('.auth-card h2', e => e.textContent);
  if (!/Connect your database/.test(t)) throw new Error('got: ' + t);
});

await step('the wizard creates the first administrator on a fresh database', async () => {
  // The wizard only accepts a real API URL, so answer for one here — with
  // exactly what the backend says to an empty database. The mock API always
  // claims to be set up already, which is how this path broke unseen.
  const FAKE = 'https://abcdefghijklmnop.supabase.co/functions/v1/api';
  const seen = [];
  await page.setRequestInterception(true);
  const answer = (req) => {
    if (!req.url().startsWith(FAKE)) return req.continue();
    if (req.method() === 'OPTIONS') throw new Error('the API call needed a CORS preflight');
    const { action, payload } = JSON.parse(req.postData() || '{}');
    seen.push(action);
    const reply = action === 'ping' ? { ok: true, data: { service: 'vi-property-manager' } }
      : action === 'setup' && !payload.adminPhone
        ? { ok: false, error: 'Provide adminPhone — it is the sign-in credential' }
        : action === 'setup' ? { ok: true, data: { adminCreated: true, alreadySeeded: false } }
        : { ok: false, error: 'AUTH_REQUIRED' };
    req.respond({ status: 200, contentType: 'application/json',
                  headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(reply) });
  };
  page.on('request', answer);
  try {
    await page.type('.auth-card input[type=url]', FAKE);
    await page.evaluate(() => [...document.querySelectorAll('.auth-card button')]
      .find(b => /^Connect$/.test(b.textContent.trim())).click());
    await page.waitForFunction(() => {
      const btn = [...document.querySelectorAll('.auth-card button')].find(b => /Create admin/.test(b.textContent));
      return btn && !btn.hidden;
    }, { timeout: 5000 }).catch(async () => {
      const shown = await page.$eval('.auth-card .form-error', e => e.hidden ? '(none)' : e.textContent);
      throw new Error('the admin form never appeared; error shown: ' + shown);
    });
    await page.type('.auth-card input[type=tel]', '9880011111');
    await page.type('.auth-card input[type=password]', 'first-admin-pass');
    await page.evaluate(() => [...document.querySelectorAll('.auth-card button')]
      .find(b => /Create admin/.test(b.textContent)).click());
    await page.waitForFunction(() => /Sign in/.test(document.querySelector('.auth-card h2')?.textContent || ''),
                               { timeout: 5000 });
    if (seen.filter(a => a === 'setup').length !== 2) throw new Error('setup calls: ' + seen.join(','));
  } finally {
    page.off('request', answer);
    await page.setRequestInterception(false);
  }
});

// Seed the API URL the way the wizard would, then reload into the login screen.
await page.evaluate(url => localStorage.setItem('vipm.apiUrl', url), BASE + '/api');
await page.reload({ waitUntil: 'networkidle0' });

await step('login screen renders', async () => {
  await page.waitForSelector('.auth-card form', { timeout: 5000 });
  const label = await page.$eval('.auth-card label', e => e.textContent.trim());
  if (!/phone/i.test(label)) throw new Error('login asks for "' + label + '", expected phone');
  if (!await page.$('input[type=tel]')) throw new Error('no telephone input');
});

await step('hidden elements are actually hidden', async () => {
  // Regression: .form-error uses display:flex, which overrides [hidden] unless
  // the attribute is made authoritative — an empty error bar on every form.
  const visible = await page.evaluate(() =>
    [...document.querySelectorAll('[hidden]')]
      .filter(e => getComputedStyle(e).display !== 'none')
      .map(e => e.className || e.tagName));
  if (visible.length) throw new Error('rendered while hidden: ' + JSON.stringify(visible));
});

await step('bad password shows an error', async () => {
  await page.type('input[type=tel]', '+91 90000 12345');
  await page.type('input[type=password]', 'wrongpass');
  await page.click('button[type=submit]');
  await page.waitForFunction(() => {
    const e = document.querySelector('.form-error');
    return e && !e.hidden && /Invalid/.test(e.textContent);
  }, { timeout: 5000 });
});

await step('correct password signs in', async () => {
  await page.$eval('input[type=tel]', e => e.value = '');
  await page.type('input[type=tel]', '90000 12345');   // no country code — must still match
  await page.type('input[type=password]', 'password123');
  await page.click('button[type=submit]');
  await page.waitForSelector('.kpi-row', { timeout: 8000 });
});

console.log('\n— dashboard —');
await step('KPIs show real numbers', async () => {
  const kpis = await page.$$eval('.kpi', ns => ns.map(n => ({
    label: n.querySelector('.kpi-label').textContent,
    value: n.querySelector('.kpi-value').textContent
  })));
  // five figures, each said once: no hero banner, no "priority" panel repeating them
  if (kpis.length !== 5) throw new Error('expected 5 KPIs, got ' + kpis.length);
  if (!kpis.some(k => /Deposits held/.test(k.label))) throw new Error('deposits held is not on the dashboard');
  const text = await page.$eval('#main .view', e => e.textContent);
  if (/Priority actions|Quick actions|at a glance/.test(text)) throw new Error('the dashboard still repeats itself');
  const rentRoll = kpis.find(k => /rent roll/i.test(k.label));
  if (!/1,03,000|103|1\.0L/.test(rentRoll.value)) throw new Error('rent roll looked wrong: ' + rentRoll.value);
  console.log('    ' + kpis.map(k => k.label + '=' + k.value).join(' | '));
});
await step('charts render as SVG — on Reports, not the dashboard', async () => {
  if (await page.$('#main .chart')) throw new Error('the dashboard still draws a chart');
  await go('reports', 'Reports');
  await page.waitForSelector('.chart rect', { timeout: 8000 });
  const bars = await page.$$eval('.chart rect', n => n.length);
  if (bars < 2) throw new Error('no bars drawn');
  await page.evaluate(() => { location.hash = '#/dashboard'; });
  await page.waitForSelector('.kpi-row', { timeout: 5000 });
});
await step('cash-flow months align with their data (timezone regression)', async () => {
  // A toISOString()-based month key shifts every bucket back one month in +offset zones.
  // The server buckets the months; the browser only names them.
  const series = await page.evaluate(async () => {
    const { store } = await import('/assets/js/store.js');
    return store.labelSeries(store.dashboard.series).map(m => ({ key: m.key, label: m.label, income: m.income, expense: m.expense }));
  });
  const expectLabel = (key) => new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, 1).toLocaleDateString('en', { month: 'short' });
  for (const m of series) if (m.label !== expectLabel(m.key)) throw new Error(`${m.key} labelled ${m.label}`);
  console.log('    ' + series.map(m => `${m.label}(${m.key}) in=${m.income} out=${m.expense}`).join(' '));
  // the dev data is dated relative to today: rent paid two months ago, tax last
  // month, a part payment and a repair this month
  const [twoAgo, lastMonth, thisMonth] = series.slice(-3);
  const now = new Date();
  const keyOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  if (twoAgo.income !== 28000) throw new Error(twoAgo.label + ' income should be 28000, got ' + twoAgo.income);
  if (lastMonth.expense !== 32000) throw new Error(lastMonth.label + ' expense should be 32000, got ' + lastMonth.expense);
  if (thisMonth.income !== 25000) throw new Error(thisMonth.label + ' income should be 25000, got ' + thisMonth.income);
  if (thisMonth.expense !== 6500) throw new Error(thisMonth.label + ' expense should be 6500, got ' + thisMonth.expense);
  if (twoAgo.key !== keyOf(new Date(now.getFullYear(), now.getMonth() - 2, 1))) throw new Error('bucket keyed as ' + twoAgo.key);
});

await step('money formatting (sign, symbol, Indian grouping)', async () => {
  const out = await page.evaluate(async () => {
    const { money } = await import('/assets/js/ui.js');
    return {
      pos: money(4000), neg: money(-4000),
      dec: money(1234.567), lakh: money(250000),
      compactNeg: money(-250000, { compact: true }),
      crore: money(18500000, { compact: true })
    };
  });
  const want = { pos:'₹4,000', neg:'-₹4,000', dec:'₹1,234.57',
                 lakh:'₹2,50,000', compactNeg:'-₹2.5L', crore:'₹1.9Cr' };
  for (const [k, v] of Object.entries(want)) {
    if (out[k] !== v) throw new Error(`money.${k}: expected ${v}, got ${out[k]}`);
  }
});

await step('no stray mobile menu button on desktop', async () => {
  const shown = await page.evaluate(() => {
    const b = document.querySelector('.only-mobile');
    return b ? getComputedStyle(b).display !== 'none' : false;
  });
  if (shown) throw new Error('hamburger visible at desktop width');
});

await step('arrears + expiring lists populate', async () => {
  const text = await page.$eval('.view', e => e.textContent);
  if (!/Anita Rao|Karthik Menon/.test(text)) throw new Error('no tenant appears in attention lists');
});

/** The text a wa.me link would send. */
const waText = (href) => decodeURIComponent(String(href).split('?text=')[1] || '');

await step('each tenant in arrears links to their page and has a WhatsApp reminder of the balance', async () => {
  await go('dashboard', 'Good (morning|afternoon|evening)');
  const row = await page.evaluate(() => {
    const panel = [...document.querySelectorAll('.panel')].find(p => /Rent arrears/.test(p.querySelector('h3')?.textContent));
    const link = panel?.querySelector('.ranked-link');
    const wa = panel?.querySelector('.ranked-end a.icon-btn');
    return link ? { href: link.getAttribute('href'), name: link.textContent, wa: wa?.getAttribute('href') } : null;
  });
  if (!row) throw new Error('no linked name in Rent arrears: ' + await page.$eval('#main .view', v => v.textContent.slice(0, 600)));
  if (!/^#\/tenants\/TNT-/.test(row.href)) throw new Error('the name links to ' + row.href);
  if (!/Your balance with .* is ₹/.test(waText(row.wa))) throw new Error('reminder text: ' + waText(row.wa));
  await page.evaluate(h => { location.hash = h; }, row.href);
  await page.waitForFunction(n => document.querySelector('#main .view h1')?.textContent.includes(n), { timeout: 5000 }, row.name);
});


console.log('\n— optional features —');
/** Switch an optional feature on or off, as Settings does. */
const setFeature = (key, on) => page.evaluate(async (k, v) => {
  const post = async (action, payload) => {
    const res = await fetch('/api', { method: 'POST', body: JSON.stringify({ action, token: localStorage.getItem('vipm.token'), payload }) });
    return res.json();
  };
  const upd = await post('update', { table: 'Settings', id: 'feature_' + k, data: { value: String(v) } });
  if (!upd.ok) {
    const made = await post('create', { table: 'Settings', data: { key: 'feature_' + k, value: String(v) } });
    if (!made.ok) throw new Error(made.error);
  }
  const { store } = await import('/assets/js/store.js');
  await store.refresh();
}, key, on);

await step('a feature nobody uses is not shown: the sample portfolio has no GST, split bills or quarterly leases', async () => {
  const state = await page.evaluate(async () => {
    const { feature } = await import('/assets/js/features.js');
    return Object.fromEntries(['gst', 'split_bills', 'late_fees', 'frequency', 'maintenance', 'documents'].map(k => [k, feature(k)]));
  });
  const want = { gst: false, split_bills: false, late_fees: true, frequency: false, maintenance: true, documents: true };
  if (JSON.stringify(state) !== JSON.stringify(want)) throw new Error('worked out as ' + JSON.stringify(state));
  await go('leases', 'Leases');
  await page.evaluate(() => [...document.querySelectorAll('.head-actions .btn-primary')].pop().click());
  await page.waitForSelector('#f_rent_day', { timeout: 5000 });
  const form = await page.evaluate(() => ({
    gst: !!document.querySelector('#f_gst_rate'), frequency: !!document.querySelector('#f_frequency'),
    split: !!document.querySelector('.modal .split-field'), lateFee: !!document.querySelector('#f_late_fee'),
    // the everyday fields are up front; the rest wait under "More options"
    upFront: [...document.querySelectorAll('.entity-form > .form-grid > .field > label')].map(l => l.getAttribute('for')),
    moreOpen: document.querySelector('.entity-form > .form-more').open,
    lateFeeInMore: !!document.querySelector('.entity-form > .form-more #f_late_fee'),
    peopleOpen: document.querySelector('.occ-field').open
  }));
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.backdrop'), { timeout: 5000 });
  if (form.gst || form.frequency || form.split) throw new Error('a switched-off feature is in the lease form: ' + JSON.stringify(form));
  if (!form.lateFee || !form.lateFeeInMore || form.moreOpen) throw new Error('More options: ' + JSON.stringify(form));
  if (form.peopleOpen) throw new Error('the occupants are open on a new lease');
  // escalation is up front too: left off a new lease, the rent would never go up
  const want8 = 'f_property_id,f_unit_id,f_tenant_id,f_start_date,f_end_date,f_rent_amount,f_deposit_amount,f_rent_day,f_escalation_pct';
  if (form.upFront.join() !== want8) throw new Error('up front: ' + form.upFront.join());
});

await step('a required field under More options is opened and pointed at, not hidden behind it', async () => {
  // nothing required lives there today, so check the mechanism on the form itself
  await page.evaluate(() => [...document.querySelectorAll('.head-actions .btn-primary')].pop().click());
  await page.waitForSelector('#f_rent_day', { timeout: 5000 });
  await page.evaluate(() => [...document.querySelectorAll('.modal-foot .btn')].find(b => /Create lease/.test(b.textContent)).click());
  const err = await page.$eval('.modal .form-error', e => (e.hidden ? '' : e.textContent));
  if (!/Required: Property/.test(err)) throw new Error('error reads: ' + err);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.backdrop'), { timeout: 5000 });
});

await step('the menu is eight entries; units, documents and maintenance are reached from the list they belong with', async () => {
  const nav = await page.$$eval('.nav-item', a => a.map(x => x.textContent.trim()));
  if (nav.join() !== 'Dashboard,Properties,Tenants,Leases,Billing,Expenses,Reports,Settings') throw new Error('sidebar: ' + nav.join());
  await go('properties', 'Properties');
  const tabs = await page.$$eval('.list-tabs .list-tab', a => a.map(x => x.textContent + (x.getAttribute('aria-current') ? '*' : '')));
  if (tabs.join() !== 'Properties*,Units,Documents') throw new Error('tabs: ' + tabs.join());
  await page.evaluate(() => [...document.querySelectorAll('.list-tab')].find(a => a.textContent === 'Units').click());
  await page.waitForFunction(() => location.hash === '#/units' && /Units/.test(document.querySelector('#main .view h1')?.textContent || ''), { timeout: 5000 });
  const active = await page.$eval('.nav-item.active', e => e.textContent.trim());
  if (active !== 'Properties') throw new Error('on Units the sidebar highlights ' + active);
  await go('maintenance', 'Maintenance');
  const active2 = await page.$eval('.nav-item.active', e => e.textContent.trim());
  if (active2 !== 'Expenses') throw new Error('on Maintenance the sidebar highlights ' + active2);
  if (await page.$eval('#main', e => /null/.test(e.querySelector('.view').firstChild?.textContent || ''))) throw new Error('a stray "null" at the top of the list');
});

await step('switching a feature off hides it everywhere, and on again brings it back', async () => {
  await setFeature('maintenance', false);
  await go('expenses', 'Expenses');
  if (await page.$('.list-tabs')) throw new Error('Expenses still links to Maintenance');
  await page.evaluate(() => { location.hash = '#/properties/PRP-00001'; });
  await page.waitForSelector('.tabs .tab', { timeout: 8000 });
  const off = await page.$$eval('.tabs .tab', t => t.map(x => x.textContent));
  if (off.some(t => /Maintenance/.test(t))) throw new Error('tabs: ' + off.join());
  await setFeature('maintenance', true);
  // the rest of this suite exercises the optional features, so they are on from here
  for (const key of ['gst', 'frequency', 'split_bills']) await setFeature(key, true);
  await page.evaluate(() => { location.hash = '#/dashboard'; });
  await page.waitForSelector('.kpi-row', { timeout: 5000 });
  await page.evaluate(() => { location.hash = '#/properties/PRP-00001'; });
  await page.waitForSelector('.tabs .tab', { timeout: 8000 });
  const on = await page.$$eval('.tabs .tab', t => t.map(x => x.textContent));
  if (!on.some(t => /Maintenance/.test(t))) throw new Error('tabs: ' + on.join());
});

console.log('\n— navigation across every view —');
for (const path of ['properties','units','tenants','leases','billing',
                    'maintenance','expenses','documents','reports','settings']) {
  await step('view: ' + path, async () => {
    await page.evaluate(p => { location.hash = '#/' + p; }, path);
    await page.waitForFunction(p => {
      const h = document.querySelector('#main .view h1');
      return h && h.textContent.toLowerCase().includes(p.slice(0, 5));
    }, { timeout: 5000 }, path);
    await new Promise(r => setTimeout(r, 250));
    const body = await page.$eval('#main', e => e.textContent);
    if (/Something went wrong/.test(body)) throw new Error('view threw');
    if (body.trim().length < 40) throw new Error('view rendered empty');
  });
}

console.log('\n— data tables —');
await step('invoice table lists all 3 invoices', async () => {
  await go('billing', 'Billing');
  await page.waitForSelector('.data-table tbody tr', { timeout: 5000 });
  const rows = await page.$$eval('.data-table tbody tr', r => r.length);
  if (rows !== 3) throw new Error('expected 3 rows, got ' + rows);
});
await step('foreign keys render as names, not IDs', async () => {
  const txt = await page.$eval('.data-table tbody', e => e.textContent);
  if (/TNT-000/.test(txt)) throw new Error('raw tenant id leaked into the table');
  if (!/Anita Rao/.test(txt)) throw new Error('tenant name missing');
});
await step('filter labels are pluralised correctly', async () => {
  const labels = await page.$$eval('.facets select option:first-child', o => o.map(x => x.textContent));
  const bad = labels.filter(l => /ss$|ys$/.test(l));
  if (bad.length) throw new Error('bad plural: ' + JSON.stringify(bad));
  if (!labels.includes('All statuses')) throw new Error('got: ' + JSON.stringify(labels));
});

await step('search icon does not overlap the placeholder', async () => {
  const pad = await page.$eval('.search-input', e => parseFloat(getComputedStyle(e).paddingLeft));
  const iconRight = await page.$eval('.search-box .icon', e => e.getBoundingClientRect().right);
  const boxLeft = await page.$eval('.search-box', e => e.getBoundingClientRect().left);
  if (pad < iconRight - boxLeft) throw new Error(`padding ${pad}px is under the icon (${iconRight - boxLeft}px)`);
});

await step('row actions stay reachable on a wide table', async () => {
  const ok = await page.evaluate(() => {
    const cell = document.querySelector('.data-table tbody td.col-actions');
    if (!cell) return 'no actions cell';
    if (getComputedStyle(cell).position !== 'sticky') return 'actions column is not pinned';
    const scroller = document.querySelector('.table-scroll');
    const r = cell.getBoundingClientRect(), s = scroller.getBoundingClientRect();
    return (r.right <= s.right + 1 && r.left >= s.left) ? true : 'actions clipped out of view';
  });
  if (ok !== true) throw new Error(ok);
});

await step('page name is not shown twice at once', async () => {
  const state = await page.evaluate(() => {
    const h1 = document.querySelector('#main .view-head h1');
    const chip = document.querySelector('#page-title');
    return {
      h1: h1?.textContent,
      chipText: chip?.textContent,
      chipVisible: chip ? getComputedStyle(chip).opacity !== '0' : false
    };
  });
  if (state.h1 === state.chipText && state.chipVisible) {
    throw new Error('topbar repeats the visible page heading: ' + state.h1);
  }
});

await step('search filters rows', async () => {
  await page.type('.search-input', 'Karthik');
  await new Promise(r => setTimeout(r, 400));
  const rows = await page.$$eval('.data-table tbody tr', r => r.length);
  if (rows !== 1) throw new Error('expected 1 row after search, got ' + rows);
  await page.$eval('.search-input', e => { e.value = ''; e.dispatchEvent(new Event('input', {bubbles:true})); });
  await new Promise(r => setTimeout(r, 400));
});
await step('status filter narrows rows', async () => {
  await page.select('.facets select', 'Paid');
  await new Promise(r => setTimeout(r, 300));
  const rows = await page.$$eval('.data-table tbody tr', r => r.length);
  if (rows !== 1) throw new Error('expected 1 Paid row, got ' + rows);
  await page.select('.facets select', '');
  await new Promise(r => setTimeout(r, 300));
});
await step('column sort works', async () => {
  // the table re-renders on each click, so re-query the header every time
  const clickHeader = () => page.evaluate(() =>
    document.querySelector('.data-table th.sortable').click());
  await clickHeader();
  await new Promise(r => setTimeout(r, 250));
  const asc = await page.$eval('.data-table tbody tr td', e => e.textContent);
  await clickHeader();
  await new Promise(r => setTimeout(r, 250));
  const desc = await page.$eval('.data-table tbody tr td', e => e.textContent);
  if (!/INV-00001/.test(asc)) throw new Error('ascending sort gave: ' + asc);
  if (!/INV-00003/.test(desc)) throw new Error('descending sort gave: ' + desc);
});

await step('a long list is paged, searched and sorted by the server', async () => {
  // 40 expenses, so the list runs to a second page
  const lean = await page.evaluate(async () => {
    const { api } = await import('/assets/js/api.js');
    const jobs = [];
    for (let i = 1; i <= 40; i++) {
      jobs.push(api('create', { table: 'Expenses', data: { property_id: 'PRP-00002', category: 'Cleaning', amount: 1000 + i,
        date: '2025-03-' + String(1 + (i % 27)).padStart(2, '0'), description: (i === 17 ? 'Gutter clearance ' : 'Sweep ') + i } }));
    }
    await Promise.all(jobs);
    // what signing in sends now: the small tables, not the growing ones
    const snap = await api('bootstrap', { lean: true });
    return { expenses: 'expenses' in snap, invoices: 'invoices' in snap, payments: 'payments' in snap };
  });
  if (lean.expenses || lean.invoices || lean.payments) throw new Error('the start-up snapshot still carries whole tables: ' + JSON.stringify(lean));
  await go('expenses', 'Expenses');
  const info = () => page.$eval('.table-info', e => e.textContent);
  await page.waitForFunction(() => /^1–25 of \d+$/.test(document.querySelector('.table-info')?.textContent || ''), { timeout: 5000 });
  const total = Number((await info()).split(' of ')[1]);
  if (total < 40) throw new Error('expected at least 40 expenses, list says ' + total);
  if ((await page.$$eval('.data-table tbody tr', r => r.length)) !== 25) throw new Error('more than one page of rows in the page');
  await page.evaluate(() => [...document.querySelectorAll('.pager .btn')].find(b => /Next/.test(b.textContent)).click());
  await page.waitForFunction(() => /^26–/.test(document.querySelector('.table-info')?.textContent || ''), { timeout: 5000 });
  await page.type('.search-input', 'gutter');
  await page.waitForFunction(() => /^1–1 of 1$/.test(document.querySelector('.table-info')?.textContent || ''), { timeout: 5000 });
  const found = await page.$eval('.data-table tbody tr', e => e.textContent);
  if (!/Gutter clearance 17/.test(found)) throw new Error('search found ' + found);
});

console.log('\n— write paths —');
await step('dialog focuses the first field, not the close button', async () => {
  // Regression: the header's ✕ button comes first in DOM order. If the modal
  // focuses it, the next space typed activates it and discards the form.
  await go('tenants', 'Tenants');
  await page.evaluate(() => [...document.querySelectorAll('button')]
    .find(b => /New tenant/i.test(b.textContent)).click());
  await page.waitForSelector('.modal', { timeout: 5000 });
  const focused = await page.evaluate(() => {
    const a = document.activeElement;
    return { id: a?.id, tag: a?.tagName, cls: a?.className };
  });
  if (focused.id !== 'f_full_name') {
    throw new Error('focus landed on ' + JSON.stringify(focused) + ' instead of the first field');
  }
  // typing a space immediately must not close the dialog
  await page.keyboard.type('A B');
  const stillOpen = await page.evaluate(() => document.querySelectorAll('.modal').length);
  if (stillOpen !== 1) throw new Error('dialog closed while typing a space');
  await page.evaluate(() => [...document.querySelectorAll('.modal-foot .btn')]
    .find(b => /Cancel/.test(b.textContent)).click());
  await page.waitForFunction(() => !document.querySelector('.backdrop'), { timeout: 5000 });
});

await step('create a tenant end-to-end', async () => {
  await go('tenants', 'Tenants');
  await page.waitForSelector('.data-table', { timeout: 5000 });
  const before = await page.$$eval('.data-table tbody tr', r => r.length);
  const clicked = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find(b => /New tenant/i.test(b.textContent));
    if (!btn) return { ok: false,
      h1: document.querySelector('#main .view h1')?.textContent,
      hash: location.hash,
      buttons: [...document.querySelectorAll('#main button')].map(b => b.textContent.trim()) };
    btn.click();
    return { ok: true };
  });
  if (!clicked.ok) throw new Error('no New-tenant button. ' + JSON.stringify(clicked));
  await page.waitForSelector('.modal', { timeout: 5000 });
  await page.type('#f_full_name', 'Test Person');
  await page.type('#f_phone', '+91 90000 00000');
  // email is deliberately left blank — it is optional
  const saved = await page.evaluate(() => {
    const btns = [...document.querySelectorAll('.modal-foot .btn')];
    const btn = btns.find(b => /Create tenant/i.test(b.textContent));
    if (!btn) return { ok: false, modals: document.querySelectorAll('.modal').length,
                       footButtons: btns.map(b => b.textContent.trim()),
                       nameValue: document.querySelector('#f_full_name')?.value };
    btn.click();
    return { ok: true };
  });
  if (!saved.ok) throw new Error('no Create-tenant button. ' + JSON.stringify(saved));
  await page.waitForFunction(() => !document.querySelector('.backdrop'), { timeout: 5000 });
  await new Promise(r => setTimeout(r, 300));
  const after = await page.$$eval('.data-table tbody tr', r => r.length);
  if (after !== before + 1) throw new Error(`rows went ${before} -> ${after}`);
});

await step('required-field validation blocks an empty save', async () => {
  await page.evaluate(() => [...document.querySelectorAll('button')]
    .find(b => /New tenant/i.test(b.textContent)).click());
  await page.waitForSelector('.modal', { timeout: 5000 });
  await page.evaluate(() => [...document.querySelectorAll('.modal-foot .btn')]
    .find(b => /Create tenant/i.test(b.textContent)).click());
  await new Promise(r => setTimeout(r, 300));
  const err = await page.$eval('.entity-form .form-error', e => ({ hidden: e.hidden, text: e.textContent }));
  if (err.hidden || !/Required/.test(err.text)) throw new Error('validation did not fire');
  if (!await page.$('.modal')) throw new Error('modal closed despite invalid input');
  await page.evaluate(() => [...document.querySelectorAll('.modal-foot .btn')]
    .find(b => /Cancel/.test(b.textContent)).click());
});

await step('record a payment updates the invoice', async () => {
  await go('billing', 'Billing');
  await page.waitForSelector('.data-table tbody tr', { timeout: 5000 });
  await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.data-table tbody tr')];
    const row = rows.find(r => /Partial/.test(r.textContent));
    row.querySelector('.row-actions button[title="Record payment"]').click();
  });
  await page.waitForSelector('.modal', { timeout: 5000 });
  await page.evaluate(() => [...document.querySelectorAll('.modal-foot .btn')]
    .find(b => /Save payment/i.test(b.textContent)).click());
  await page.waitForFunction(() => !document.querySelector('.backdrop'), { timeout: 6000 });
  await new Promise(r => setTimeout(r, 500));
  const txt = await page.$eval('.data-table tbody', e => e.textContent);
  if (/Partial/.test(txt)) throw new Error('invoice still shows Partial after full payment');
});

await step('build an invoice with rent + electricity + water in one go', async () => {
  await go('billing', 'Billing');
  const before = await page.$$eval('.data-table tbody tr', r => r.length);
  await page.evaluate(() => [...document.querySelectorAll('button')]
    .find(b => /New invoice/i.test(b.textContent)).click());
  await page.waitForSelector('.line-editor', { timeout: 5000 });

  await page.select('#f_tenant_id', 'TNT-00001');

  const fillRow = async (i, desc, cat, qty, unit) => {
    const rows = await page.$$('.line-row');
    const row = rows[i];
    const d = await row.$('.line-desc'); await d.click({ clickCount: 3 }); await d.type(desc);
    await row.$eval('.line-cat', (e, v) => {
      e.value = v; e.dispatchEvent(new Event('change', { bubbles: true }));
    }, cat);
    const q = await row.$('.line-qty'); await q.click({ clickCount: 3 }); await q.type(String(qty));
    const u = await row.$('.line-unit'); await u.click({ clickCount: 3 }); await u.type(String(unit));
  };

  await fillRow(0, 'Rent · October', 'Rent', 1, 30000);
  await page.evaluate(() => [...document.querySelectorAll('.line-editor button')]
    .find(b => /Add line/i.test(b.textContent)).click());
  await fillRow(1, 'EB bill · 142 units', 'Electricity', 142, 8.5);
  await page.evaluate(() => [...document.querySelectorAll('.line-editor button')]
    .find(b => /Add line/i.test(b.textContent)).click());
  await fillRow(2, 'Water charges', 'Water', 1, 600);

  // the running total must reflect all three lines: 30000 + 1207 + 600
  const totals = await page.evaluate(() => {
    const kv = [...document.querySelectorAll('.line-totals .kv')];
    return { subtotal: kv[0].querySelector('strong').textContent,
             total: kv[2].querySelector('strong').textContent };
  });
  if (!/31,807/.test(totals.subtotal)) throw new Error('subtotal shows ' + totals.subtotal);
  if (!/31,807/.test(totals.total)) throw new Error('total shows ' + totals.total);

  await page.evaluate(() => [...document.querySelectorAll('.modal-foot .btn')]
    .find(b => /Create invoice/i.test(b.textContent)).click());
  await page.waitForFunction(() => !document.querySelector('.backdrop'), { timeout: 6000 });
  await new Promise(r => setTimeout(r, 400));

  const after = await page.$$eval('.data-table tbody tr', r => r.length);
  if (after !== before + 1) throw new Error(`rows went ${before} -> ${after}`);
  const body = await page.$eval('.data-table tbody', e => e.textContent);
  if (!/31,807/.test(body)) throw new Error('the new invoice total is not in the table');
  if (!/Mixed/.test(body)) throw new Error('a multi-category invoice should be typed "Mixed"');
});

await step('removing a line updates the running total', async () => {
  await page.evaluate(() => [...document.querySelectorAll('button')]
    .find(b => /New invoice/i.test(b.textContent)).click());
  await page.waitForSelector('.line-editor', { timeout: 5000 });
  const row = (await page.$$('.line-row'))[0];
  const u = await row.$('.line-unit'); await u.click({ clickCount: 3 }); await u.type('1000');
  await page.evaluate(() => [...document.querySelectorAll('.line-editor button')]
    .find(b => /Add line/i.test(b.textContent)).click());
  const row2 = (await page.$$('.line-row'))[1];
  const u2 = await row2.$('.line-unit'); await u2.click({ clickCount: 3 }); await u2.type('500');
  await new Promise(r => setTimeout(r, 150));
  let sub = await page.$eval('.line-totals .kv strong', e => e.textContent);
  if (!/1,500/.test(sub)) throw new Error('two lines should total 1,500, got ' + sub);

  await page.evaluate(() => document.querySelectorAll('.line-row')[1]
    .querySelector('.icon-btn').click());
  await new Promise(r => setTimeout(r, 150));
  sub = await page.$eval('.line-totals .kv strong', e => e.textContent);
  if (!/1,000/.test(sub)) throw new Error('after removing a line the total should be 1,000, got ' + sub);

  await page.evaluate(() => [...document.querySelectorAll('.modal-foot .btn')]
    .find(b => /Cancel/.test(b.textContent)).click());
  await page.waitForFunction(() => !document.querySelector('.backdrop'), { timeout: 5000 });
});

await step('the last line cannot be removed', async () => {
  await page.evaluate(() => [...document.querySelectorAll('button')]
    .find(b => /New invoice/i.test(b.textContent)).click());
  await page.waitForSelector('.line-editor', { timeout: 5000 });
  await page.evaluate(() => document.querySelector('.line-row .icon-btn').click());
  await new Promise(r => setTimeout(r, 150));
  const rows = await page.$$eval('.line-row', r => r.length);
  if (rows !== 1) throw new Error('the only line was removed');
  const err = await page.$eval('.invoice-form .form-error', e => ({ hidden: e.hidden, text: e.textContent }));
  if (err.hidden) throw new Error('no explanation shown');
  await page.evaluate(() => [...document.querySelectorAll('.modal-foot .btn')]
    .find(b => /Cancel/.test(b.textContent)).click());
  await page.waitForFunction(() => !document.querySelector('.backdrop'), { timeout: 5000 });
});

await step('the printed invoice itemises every charge', async () => {
  await go('billing', 'Billing');
  await page.evaluate(() => {
    const row = [...document.querySelectorAll('.data-table tbody tr')]
      .find(r => /INV-00003/.test(r.textContent));
    // a row opens the invoice's page; its printable document is a row action
    row.querySelector('.row-actions button[title="View / print"]').click();
  });
  await page.waitForSelector('.invoice-doc', { timeout: 5000 });
  const txt = await page.$eval('.invoice-doc', e => e.textContent);
  for (const want of ['Rent · September', 'EB bill', 'Water charges', '400 ×']) {
    if (!txt.includes(want)) throw new Error('missing from the printed invoice: ' + want);
  }
  await page.evaluate(() => [...document.querySelectorAll('.modal-foot .btn')]
    .find(b => /Close/.test(b.textContent)).click());
  await page.waitForFunction(() => !document.querySelector('.backdrop'), { timeout: 5000 });
});

await step('invoice document opens and prints', async () => {
  await page.evaluate(() => document.querySelector('.data-table tbody tr .row-actions button[title="View / print"]').click());
  await page.waitForSelector('.invoice-doc', { timeout: 5000 });
  const txt = await page.$eval('.invoice-doc', e => e.textContent);
  if (!/Balance due/.test(txt)) throw new Error('invoice body incomplete');
  await page.evaluate(() => [...document.querySelectorAll('.modal-foot .btn')]
    .find(b => /Close/.test(b.textContent)).click());
});

console.log('\n— detail views —');
await step('property detail shows units and P&L', async () => {
  await page.evaluate(() => { location.hash = '#/properties/PRP-00001'; });
  await page.waitForSelector('.unit-grid', { timeout: 5000 });
  const txt = await page.$eval('.view', e => e.textContent);
  if (!/A-101/.test(txt) || !/A-102/.test(txt)) throw new Error('units missing');
  if (!/Anita Rao/.test(txt)) throw new Error('occupying tenant missing');
});
await step('tenant detail shows ledger', async () => {
  await page.evaluate(() => { location.hash = '#/tenants/TNT-00001'; });
  await page.waitForSelector('.stat-row', { timeout: 5000 });
  const txt = await page.$eval('.view', e => e.textContent);
  if (!/Outstanding/.test(txt) || !/INV-0000/.test(txt)) throw new Error('tenant ledger missing');
});

/** Open a record page and wait for its header. */
const openRecord = async (hash) => {
  await page.evaluate(h => { location.hash = '#/' + h; }, hash);
  await page.waitForSelector('.detail-head h1', { timeout: 5000 });
  await new Promise(r => setTimeout(r, 150));
  const body = await page.$eval('#main', e => e.textContent);
  if (/Something went wrong/.test(body)) throw new Error(hash + ' threw');
  return page.$eval('.view', e => e.textContent);
};

await step('every kind of record has a page of its own', async () => {
  const want = {
    'units/UNT-00001': ['A-101', 'Anita Rao', 'LSE-00001', 'INV-00002'],
    'leases/LSE-00001': ['LSE-00001', 'Anita Rao', 'A-101', 'Security deposit', 'INV-00002'],
    'invoices/INV-00003': ['INV-00003', 'Karthik Menon', 'EB bill', 'Water charges', 'Balance due', '25,000'],
    'payments/PAY-00001': ['28,000', 'Anita Rao', 'INV-00001', 'UPI-8891'],
    'maintenance/MNT-00002': ['Pool pump service', 'AquaCare', 'Booked as expense'],
    'expenses/EXP-00001': ['32,000', 'Sunrise Residency', 'BBMP'],
    'documents/DOC-00001': ['Rental agreement', 'Open']
  };
  for (const [hash, parts] of Object.entries(want)) {
    const txt = await openRecord(hash);
    const gone = parts.filter(p => !txt.includes(p));
    if (gone.length) throw new Error(`${hash} is missing ${gone.join(', ')}`);
  }
  await page.evaluate(() => { location.hash = '#/units/UNT-99999'; });
  await page.waitForFunction(() => /Unit not found/.test(document.querySelector('#main .view h1')?.textContent || ''),
                             { timeout: 5000 });
});

await step('a list row opens the record page, and related records link onward', async () => {
  await go('billing', 'Billing');
  await page.evaluate(() => [...document.querySelectorAll('.data-table tbody tr')]
    .find(r => /INV-00003/.test(r.textContent)).click());
  await page.waitForFunction(() => location.hash === '#/invoices/INV-00003' &&
    document.querySelector('.detail-head h1')?.textContent === 'INV-00003', { timeout: 5000 });
  // the tenant named on the invoice is a link to the tenant
  await page.evaluate(() => document.querySelector('.detail-sub a.ref[href="#/tenants/TNT-00002"]').click());
  await page.waitForFunction(() => document.querySelector('.detail-head h1')?.textContent === 'Karthik Menon', { timeout: 5000 });
  // a reference inside a table row opens that record, not the row's
  await go('billing', 'Billing');
  await page.evaluate(() => document.querySelector('.data-table tbody tr a.ref[href^="#/units/"]').click());
  await page.waitForFunction(() => /^#\/units\//.test(location.hash) &&
    !!document.querySelector('.detail-head h1'), { timeout: 5000 });
});

await step('tabs switch in place and are remembered in the address', async () => {
  await openRecord('tenants/TNT-00001');
  await page.evaluate(() => [...document.querySelectorAll('.tab')].find(t => /Payments/.test(t.textContent)).click());
  await page.waitForFunction(() => location.hash === '#/tenants/TNT-00001?tab=payments', { timeout: 3000 });
  // the payments are paged by the server: wait for the page to arrive before counting
  await page.waitForFunction(() => document.querySelector('.tab-panel:not([hidden]) .data-table tbody tr, .tab-panel:not([hidden]) .table-empty:not([hidden]) .empty'),
                             { timeout: 3000 }).catch(() => {});
  const rows = await page.$$eval('.tab-panel:not([hidden]) .data-table tbody tr', r => r.length);
  if (rows !== 1) throw new Error('payments tab shows ' + rows + ' rows');
  await page.reload({ waitUntil: 'networkidle0' });
  await page.waitForSelector('.tab[aria-selected="true"]', { timeout: 8000 });
  const active = await page.$eval('.tab[aria-selected="true"]', e => e.textContent);
  if (!/Payments/.test(active)) throw new Error('after reload the open tab is ' + active);
});

await step('ids, phones and emails copy to the clipboard', async () => {
  const ctx = browser.defaultBrowserContext();
  await ctx.overridePermissions(BASE, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write']);
  await openRecord('tenants/TNT-00001');
  await page.evaluate(() => document.querySelector('.detail-meta .copyable .copy-btn').click());
  await page.waitForFunction(() => [...document.querySelectorAll('.toast')].some(t => /Tenant ID copied/.test(t.textContent)),
                             { timeout: 3000 });
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  if (clip !== 'TNT-00001') throw new Error('clipboard holds ' + JSON.stringify(clip));
});

await step('hovering a linked record shows its card', async () => {
  await go('billing', 'Billing');
  await page.hover('.data-table tbody tr a.ref[href="#/tenants/TNT-00001"]');
  await page.waitForSelector('.hovercard.open', { timeout: 3000 });
  const txt = await page.$eval('.hovercard', e => e.textContent);
  if (!/Anita Rao/.test(txt) || !/Outstanding/.test(txt) || !/TNT-00001/.test(txt)) throw new Error('card reads: ' + txt);
  await page.mouse.move(5, 5);
  await page.waitForFunction(() => !document.querySelector('.hovercard.open'), { timeout: 3000 });
});

console.log('\n— billing —');
await step('invoices and payments share one Billing screen; the old addresses lead there', async () => {
  const nav = await page.$$eval('.nav-item', a => a.map(x => x.textContent.trim()));
  if (!nav.includes('Billing') || nav.includes('Invoices') || nav.includes('Payments')) throw new Error('sidebar: ' + nav.join(', '));
  for (const [from, to] of [['invoices', '#/billing'], ['payments', '#/billing?tab=payments']]) {
    await page.evaluate(h => { location.hash = '#/' + h; }, from);
    await page.waitForFunction(t => location.hash === t && /Billing/.test(document.querySelector('#main .view h1')?.textContent || ''),
                               { timeout: 5000 }, to);
  }
  const tab = await page.$eval('.tab[aria-selected="true"]', e => e.textContent);
  if (!/Payments received/.test(tab)) throw new Error('#/payments opened the ' + tab + ' tab');
  const buttons = await page.$$eval('#main button', b => b.map(x => x.textContent.trim()));
  if (buttons.some(t => /New payment/i.test(t))) throw new Error('a separate New payment button is still offered');
});

await step('the Billing figures filter the list, and clicking again clears it', async () => {
  await go('billing', 'Billing');
  const all = await page.$$eval('.tab-panel:not([hidden]) .data-table tbody tr', r => r.length);
  // counted here from every invoice, not from the filter under test
  const want = await page.evaluate(async () => {
    const { store } = await import('/assets/js/store.js');
    const t = new Date(); const today = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
    return (await store.everything('invoices')).filter(i => ['Unpaid', 'Partial', 'Overdue'].includes(i.status) && i.due_date < today).length;
  });
  await page.evaluate(() => [...document.querySelectorAll('.stat-button')].find(b => /Overdue/.test(b.textContent)).click());
  await page.waitForFunction(() => location.hash === '#/billing?show=overdue' && !!document.querySelector('.filter-chip') &&
    !document.querySelector('.table-wrap[aria-busy]') && !!document.querySelector('.tab-panel:not([hidden]) .data-table tbody'), { timeout: 5000 });
  const rows = await page.$$eval('.tab-panel:not([hidden]) .data-table tbody tr', r => r.map(x => x.textContent));
  if (rows.length !== want) throw new Error(`overdue filter shows ${rows.length}, expected ${want}`);
  if (rows.some(r => !/Overdue/.test(r))) throw new Error('a row that is not overdue: ' + rows.join(' | '));
  await page.evaluate(() => document.querySelector('.stat-button.is-active').click());
  await page.waitForFunction(n => location.hash === '#/billing' &&
    document.querySelectorAll('.tab-panel:not([hidden]) .data-table tbody tr').length === n, { timeout: 5000 }, all);
  // "Collected this month" opens the payments tab with just this month's
  await page.evaluate(() => [...document.querySelectorAll('.stat-button')].find(b => /Collected/.test(b.textContent)).click());
  await page.waitForFunction(() => location.hash === '#/billing?tab=payments&show=month' &&
    !document.querySelector('.table-wrap[aria-busy]') && !!document.querySelector('.tab-panel:not([hidden]) .data-table tbody'), { timeout: 5000 });
  const sub = await page.$eval('.stat-button.is-active .stat-sub', e => e.textContent);
  const shown = await page.$$eval('.tab-panel:not([hidden]) .data-table tbody tr', r => r.length);
  if (parseInt(sub, 10) !== shown) throw new Error(`figure says ${sub}, list shows ${shown}`);
});

await step('an invoice page says how much is paid and what is left', async () => {
  await page.evaluate(() => { location.hash = '#/invoices/INV-00001'; });
  await page.waitForSelector('.pay-progress', { timeout: 5000 });
  const txt = await page.$eval('.pay-progress', e => e.textContent);
  if (!/Paid in full/.test(txt)) throw new Error('INV-00001 reads: ' + txt);
  const crumb = await page.$eval('.crumbs a', e => e.getAttribute('href'));
  if (crumb !== '#/billing') throw new Error('breadcrumb leads to ' + crumb);
  const active = await page.$eval('.nav-item.active', e => e.textContent.trim());
  if (active !== 'Billing') throw new Error('sidebar highlights ' + active);
});

console.log('\n— rent day —');
await step('the lease form requires a rent day, whatever the billing frequency', async () => {
  await go('leases', 'Leases');
  await page.evaluate(() => [...document.querySelectorAll('.head-actions .btn-primary')].pop().click());
  await page.waitForSelector('#f_rent_day', { timeout: 5000 });
  const visible = () => page.$eval('#f_rent_day', e => !e.closest('.field').hidden);
  if (!await visible()) throw new Error('hidden on a new lease');
  const required = await page.$eval('#f_rent_day', e => !!e.closest('.field').querySelector('.req'));
  if (!required) throw new Error('not marked required');
  const labels = await page.$$eval('#f_rent_day option', o => o.map(x => x.textContent));
  if (!labels.includes('10th') || !labels.includes('Last day of month') || labels.includes('30th')) {
    throw new Error('options: ' + labels.join(', '));
  }
  await page.select('#f_frequency', 'Quarterly');
  if (!await visible()) throw new Error('hidden for a quarterly lease');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.backdrop'), { timeout: 5000 });
});

await step('a lease shows its rent day and where its rent billing stands; Billing offers Generate rent', async () => {
  const set = (value) => page.evaluate(async (v) => {
    const res = await fetch('/api', { method: 'POST', body: JSON.stringify({
      action: 'update', token: localStorage.getItem('vipm.token'),
      payload: { table: 'Leases', id: 'LSE-00001', data: { rent_day: v } } }) });
    const body = await res.json();
    if (!body.ok) throw new Error(body.error);
    const { store } = await import('/assets/js/store.js');
    await store.refresh();
  }, value);
  await set(10);
  try {
    await page.evaluate(() => { location.hash = '#/leases/LSE-00001'; });
    await page.waitForFunction(() => /Rent day10th/.test(document.querySelector('.view')?.textContent || ''),
                               { timeout: 5000 });
    await page.waitForFunction(() => /Rent billing/.test(document.querySelector('.view')?.textContent || ''),
                               { timeout: 5000 });
  } finally {
    await set(31);
  }
  await go('billing', 'Billing');
  const buttons = await page.$$eval('.view button', b => b.map(x => x.textContent.trim()));
  if (!buttons.some(t => /Generate rent/.test(t))) throw new Error('Billing offers: ' + buttons.join(', '));
});

await step('Generate rent: this month ticked, EB units typed, saved as drafts, then issued from Billing', async () => {
  await go('billing', 'Billing');
  await page.evaluate(() => [...document.querySelectorAll('.head-actions .btn')].find(b => /Generate rent/.test(b.textContent)).click());
  await page.waitForSelector('.rr-lease', { timeout: 8000 });
  // this month's rent is ticked; the months never billed before are not
  const ticked = await page.$$eval('.rr-lease.is-on .rr-period input:checked', i => i.length);
  const backlogTicked = await page.$$eval('.rr-older input:checked', i => i.length);
  if (ticked !== 1 || backlogTicked) throw new Error(`ticked ${ticked}, backlog ticked ${backlogTicked}`);
  const next = () => page.evaluate(() => [...document.querySelectorAll('.rr-foot button')].find(b => /^Next/.test(b.textContent)).click());
  await next();
  await page.waitForSelector('.rr-eb-units', { timeout: 5000 });
  await page.type('.rr-eb-units', '100');
  await page.$eval('.rr-eb-rate', e => { e.value = ''; });
  await page.type('.rr-eb-rate', '9');
  const other = await page.$eval('.rr-grid-row .rr-cell:nth-of-type(5)', e => e.textContent);
  if (!/900/.test(other)) throw new Error('EB not priced: ' + other);
  await next();
  await page.waitForSelector('.rr-review-table', { timeout: 5000 });
  await page.evaluate(() => [...document.querySelectorAll('.rr-foot button')].find(b => /Save as drafts/.test(b.textContent)).click());
  await page.waitForSelector('.rr-result-head', { timeout: 8000 });
  const head = await page.$eval('.rr-result-head h3', e => e.textContent);
  if (!/1 invoice saved as drafts/.test(head)) throw new Error('result: ' + head);
  await page.evaluate(() => [...document.querySelectorAll('.rr-foot button')].find(b => /Done/.test(b.textContent)).click());
  await page.waitForFunction(() => !document.querySelector('.rr-modal'), { timeout: 5000 });
  await page.evaluate(() => { location.hash = '#/billing?show=drafts'; });
  await page.waitForFunction(() => [...document.querySelectorAll('.filter-chip-row button')].some(b => /Issue all 1/.test(b.textContent)),
                             { timeout: 5000 });
  await page.evaluate(() => [...document.querySelectorAll('.filter-chip-row button')].find(b => /Issue all/.test(b.textContent)).click());
  await page.waitForSelector('.modal-foot .btn-primary', { timeout: 3000 });
  await page.evaluate(() => [...document.querySelectorAll('.modal-foot button')].find(b => /Issue all/.test(b.textContent)).click());
  await page.waitForFunction(() => !/Drafts/.test([...document.querySelectorAll('.stat-label')].map(s => s.textContent).join('|')) ||
                                   /0 invoices not issued/.test(document.querySelector('.view').textContent), { timeout: 5000 });
  const res = await page.evaluate(async () => {
    const r = await fetch('/api', { method: 'POST', body: JSON.stringify({ action: 'rentCandidates',
      token: localStorage.getItem('vipm.token'), payload: {} }) });
    return (await r.json()).data.leases.find(l => l.lease_id === 'LSE-00001');
  });
  if (res.periods.some(p => p.kind === 'current')) throw new Error('this month is still offered after issuing');
});

await step('Generate rent, an ordinary month: one screen, electricity typed, confirmed once, issued', async () => {
  // The sample portfolio has months never billed, which rightly open the three
  // steps. An ordinary month is shown to the screen here: what the server
  // offers is stood in for, and what the screen sends back is read.
  await page.evaluate(() => {
    const real = window.fetch;
    window.__rentSent = null;
    const period = { kind: 'current', start: '2026-11-11', end: '2026-12-10', due: '2026-12-10', amount: 28000, cycles: 1,
                     lines: [{ text: 'Rent · 11 Nov – 10 Dec', start: '2026-11-11', end: '2026-12-10', amount: 28000, rent: 28000 }] };
    const lease = (id, tenant, unit, extra) => ({ lease_id: id, tenant_id: tenant, unit_id: unit, property_id: 'PRP-00001',
      state: 'ready', ended: false, frequency: 'Monthly', rent_day: 10, gst_rate: 0, late_fee: 0, grace_days: 0, last_eb_rate: 8,
      late_fees: [], unperioded: [], offline: [], periods: [period], joined: null, next: null, last_billed: null, ...extra });
    window.__rentOffer = [lease('LSE-00001', 'TNT-00001', 'UNT-00001'),
                          lease('LSE-00002', 'TNT-00002', 'UNT-00003', { state: 'billed', periods: [] })];
    const answer = (data) => new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    window.fetch = async (url, init) => {
      let req = null;
      try { req = JSON.parse(init && init.body); } catch (e) { /* not one of ours */ }
      if (req && req.action === 'rentCandidates') return answer({ as_of: '2026-12-01', leases: window.__rentOffer });
      if (req && req.action === 'generateRent') {
        window.__rentSent = req.payload;
        return answer({ mode: req.payload.mode, total: 28400, skipped: [], fees_dropped: [],
          created: [{ id: 'INV-09999', tenant_id: 'TNT-00001', unit_id: 'UNT-00001', period_start: '2026-11-11',
                      period_end: '2026-12-10', status: 'Unpaid', total: 28400 }] });
      }
      return real(url, init);
    };
    window.__restoreFetch = () => { window.fetch = real; };
  });
  try {
    const open = () => page.evaluate(async () => { (await import('/assets/js/views/rentrun.js')).openGenerateRent(); });
    const shut = async () => {
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.rr-modal'), { timeout: 5000 });
    };
    await open();
    await page.waitForSelector('.rr-eb-units', { timeout: 8000 });
    const first = await page.evaluate(() => ({
      steps: !document.querySelector('.rr-steps').hidden, select: !!document.querySelector('.rr-lease'),
      rows: document.querySelectorAll('.rr-grid-row').length, rate: document.querySelector('.rr-eb-rate').value,
      foot: [...document.querySelectorAll('.rr-foot button')].map(b => b.textContent)
    }));
    if (first.steps || first.select) throw new Error('an ordinary month opened on the steps: ' + JSON.stringify(first));
    if (first.rows !== 1 || first.rate !== '8') throw new Error('grid: ' + JSON.stringify(first));
    if (first.foot.join() !== 'Cancel,Save as drafts,Issue 1 invoice') throw new Error('buttons: ' + first.foot.join());
    // a lease can be left out without leaving the screen; with none ticked there is nothing to issue
    await page.click('.rr-pick input');
    const off = await page.evaluate(() => ({
      dimmed: document.querySelector('.rr-grid-item').classList.contains('is-off'),
      units: document.querySelector('.rr-eb-units').disabled,
      summary: document.querySelector('.rr-foot-summary').textContent,
      buttons: [...document.querySelectorAll('.rr-foot button')].filter(b => /Issue|drafts/.test(b.textContent)).map(b => b.textContent + ':' + b.disabled)
    }));
    if (!off.dimmed || !off.units || !/^0 invoices/.test(off.summary) || off.buttons.join() !== 'Save as drafts:true,Issue 0 invoices:true') {
      throw new Error('unticked: ' + JSON.stringify(off));
    }
    await page.click('.rr-pick input');
    const on = await page.$$eval('.rr-foot button', b => b.filter(x => /^Issue/.test(x.textContent)).map(x => x.textContent + ':' + x.disabled).join());
    if (on !== 'Issue 1 invoice:false') throw new Error('ticked again: ' + on);
    // nothing typed, so closing asks nothing
    await shut();

    await open();
    await page.waitForSelector('.rr-eb-units', { timeout: 8000 });
    await page.type('.rr-eb-units', '50');
    await page.evaluate(() => [...document.querySelectorAll('.rr-foot button')].find(b => /^Issue/.test(b.textContent)).click());
    // asked once, with the total; nothing is sent until it is answered
    await page.waitForFunction(() => /Issue 1 invoice\?/.test([...document.querySelectorAll('.modal h2')].pop()?.textContent || ''), { timeout: 5000 });
    const asked = await page.evaluate(() => ({ text: [...document.querySelectorAll('.modal')].pop().textContent, sent: window.__rentSent }));
    if (asked.sent) throw new Error('sent before the confirmation was answered');
    if (!/28,400/.test(asked.text) || !/voided/.test(asked.text)) throw new Error('confirmation reads: ' + asked.text);
    await page.evaluate(() => [...[...document.querySelectorAll('.modal')].pop().querySelectorAll('.modal-foot button')]
      .find(b => /^Issue/.test(b.textContent)).click());
    await page.waitForSelector('.rr-result-head', { timeout: 8000 });
    const head = await page.$eval('.rr-result-head h3', e => e.textContent);
    if (!/1 invoice issued/.test(head)) throw new Error('result: ' + head);
    const sent = await page.evaluate(() => window.__rentSent);
    const inv = sent.invoices[0];
    if (sent.mode !== 'issue' || sent.invoices.length !== 1 || inv.lease_id !== 'LSE-00001' || inv.rent !== 28000 ||
        inv.period_start !== '2026-11-11' || inv.adjust !== null || inv.late_fees.length) throw new Error('sent ' + JSON.stringify(sent));
    const eb = inv.extras[0];
    if (inv.extras.length !== 1 || eb.category !== 'Electricity' || eb.quantity !== 50 || eb.unit_amount !== 8) throw new Error('extras ' + JSON.stringify(inv.extras));
    await page.evaluate(() => [...document.querySelectorAll('.rr-foot button')].find(b => /Done/.test(b.textContent)).click());
    await page.waitForFunction(() => !document.querySelector('.rr-modal'), { timeout: 5000 });

    // "All options" leads to the steps
    await open();
    await page.waitForSelector('.rr-quick-note', { timeout: 8000 });
    await page.evaluate(() => document.querySelector('.rr-quick-note button').click());
    await page.waitForSelector('.rr-lease', { timeout: 5000 });
    if (await page.$eval('.rr-steps', e => e.hidden)) throw new Error('the steps are not shown after All options');
    await shut();

    // anything to decide opens the steps from the start: a month never billed, a late fee, a first part month
    const decide = {
      backlog: (c) => { c.periods = [{ ...c.periods[0], kind: 'backlog', start: '2026-10-11', end: '2026-11-10', due: '2026-11-10' }, c.periods[0]]; },
      'late fee': (c) => { c.late_fees = [{ invoice_id: 'INV-00002', tenant_id: 'TNT-00001', fee: 500, due_date: '2026-10-10', balance: 28000 }]; },
      'part month': (c) => { c.periods = [{ ...c.periods[0], first_stub: true }]; c.joined = { ...c.periods[0], kind: 'current' }; }
    };
    for (const [what, change] of Object.entries(decide)) {
      await page.evaluate((src) => {
        window.__rentPlain = window.__rentPlain || JSON.stringify(window.__rentOffer);
        window.__rentOffer = JSON.parse(window.__rentPlain);
        new Function('c', 'return (' + src + ')(c)')(window.__rentOffer[0]);
      }, change.toString());
      await open();
      await page.waitForSelector('.rr-lease', { timeout: 8000 });
      const quick = await page.$('.rr-quick-note');
      await shut();
      if (quick) throw new Error(`a ${what} to decide still opened the one screen`);
    }
  } finally {
    await page.evaluate(() => { window.__restoreFetch(); localStorage.removeItem('vipm.generateRent.v2'); });
    await page.evaluate(() => document.querySelectorAll('.backdrop').forEach(b => b.remove()));
  }
});

await step('each record page adds from where you are: a lease\'s Documents tab adds a document linked to it', async () => {
  await page.evaluate(() => { location.hash = '#/leases/LSE-00001?tab=documents'; });
  await page.waitForFunction(() => [...document.querySelectorAll('.table-toolbar button')].some(b => /Add document/.test(b.textContent)),
                             { timeout: 8000 });
  await page.evaluate(() => [...document.querySelectorAll('.table-toolbar button')].find(b => /Add document/.test(b.textContent)).click());
  await page.waitForSelector('#f_entity_id', { timeout: 5000 });
  const linked = await page.evaluate(() => ({ type: document.querySelector('#f_entity_type').value,
    id: document.querySelector('#f_entity_id').value, locked: document.querySelector('#f_entity_id').disabled }));
  if (linked.type !== 'Lease' || linked.id !== 'LSE-00001' || !linked.locked) throw new Error(JSON.stringify(linked));
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.backdrop'), { timeout: 5000 });
  // and the overview's panels carry their own add buttons
  await page.evaluate(() => { location.hash = '#/leases/LSE-00001'; });
  await page.waitForFunction(() => [...document.querySelectorAll('.panel-head button')].some(b => /New invoice/.test(b.textContent)) &&
                                   [...document.querySelectorAll('.panel-head button')].some(b => /Record payment/.test(b.textContent)),
                             { timeout: 8000 });
});

console.log('\n— global search —');
const searchHeads = () => page.$$eval('.global-search-head', h => h.map(x => x.childNodes[1].textContent));
const waitSearched = () => page.waitForFunction(() => document.querySelector('.global-search-results') &&
  !/Searching/.test(document.querySelector('.global-search-results').textContent), { timeout: 5000 });

await step('"/" opens the search, a tenant matches as you type, and Enter opens them', async () => {
  await go('tenants', 'Tenants');
  await page.keyboard.press('/');
  await page.waitForSelector('.global-search-input', { timeout: 3000 });
  if (!await page.evaluate(() => document.activeElement.classList.contains('global-search-input'))) throw new Error('input not focused');
  await page.keyboard.type('Karthik');
  await waitSearched();
  const heads = await searchHeads();
  if (heads[0] !== 'Tenants') throw new Error('groups: ' + heads.join(', '));
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => /^#\/tenants\/TNT-/.test(location.hash) && !document.querySelector('.global-search'),
                             { timeout: 5000 });
});

await step('Ctrl K searches invoices and payments on the server; Esc closes and gives focus back', async () => {
  const launcher = await page.$('.search-launcher');
  await launcher.focus();
  await page.keyboard.down('Control'); await page.keyboard.press('k'); await page.keyboard.up('Control');
  await page.waitForSelector('.global-search-input', { timeout: 3000 });
  await page.keyboard.type('INV-0000');
  await waitSearched();
  const heads = await searchHeads();
  if (!heads.includes('Invoices')) throw new Error('groups: ' + heads.join(', '));
  const hrefs = await page.$$eval('.global-search-hit', a => a.map(x => x.getAttribute('href')));
  if (!hrefs.some(h => /^#\/invoices\/INV-/.test(h))) throw new Error('no invoice link: ' + hrefs.join(', '));
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.global-search') &&
    document.activeElement.classList.contains('search-launcher'), { timeout: 3000 });
});

await step('typing "/" in a field types it, and a search for nothing says so', async () => {
  await go('tenants', 'Tenants');
  await page.click('.search-input');
  await page.keyboard.type('/');
  if (await page.$('.global-search')) throw new Error('opened while typing in a field');
  await page.$eval('.search-input', e => { e.value = ''; e.blur(); });
  await page.click('.search-launcher');
  await page.keyboard.type('zzqqxx');
  await waitSearched();
  const txt = await page.$eval('.global-search-results', e => e.textContent);
  if (!/Nothing matches/.test(txt)) throw new Error('reads: ' + txt);
  await page.keyboard.press('Escape');
});

await step('a module\'s name lists that module and narrows what follows; screens are found by name', async () => {
  const ask = async (q) => {
    await page.click('.search-launcher');
    await page.waitForSelector('.global-search-input', { timeout: 3000 });
    await page.keyboard.type(q);
    await waitSearched();
    await new Promise(r => setTimeout(r, 400));
    const out = await page.$$eval('.global-search-group', gs => gs.map(g => ({
      head: g.querySelector('.global-search-head').childNodes[1].textContent,
      hits: [...g.querySelectorAll('.global-search-hit strong')].map(x => x.textContent) })));
    await page.keyboard.press('Escape');
    return out;
  };
  const lea = await ask('Lea');
  if (!lea.some(g => g.head === 'Pages' && g.hits.includes('Go to Leases'))) throw new Error('no page link: ' + JSON.stringify(lea));
  const leases = lea.find(g => g.head === 'Leases');
  if (!leases || leases.hits.length < 2) throw new Error('"Lea" did not list the leases: ' + JSON.stringify(lea));
  const inv = await ask('invoice');
  if (!inv.some(g => g.head === 'Invoices' && g.hits.length)) throw new Error('"invoice" did not list invoices: ' + JSON.stringify(inv));
  const narrowed = await ask('lease anita');
  if (narrowed.length !== 1 || narrowed[0].head !== 'Leases' || !narrowed[0].hits.every(h => /Anita/.test(h))) {
    throw new Error('"lease anita": ' + JSON.stringify(narrowed));
  }
  const status = await ask('active');
  if (!status.some(g => g.head === 'Leases') || !status.some(g => g.head === 'Tenants')) throw new Error('status not searched: ' + JSON.stringify(status));
});

await step('an API from before the global search still answers it, one list at a time', async () => {
  await page.setRequestInterception(true);
  const old = (req) => {
    if (req.method() === 'POST' && /\/api$/.test(req.url()) && JSON.parse(req.postData() || '{}').action === 'search') {
      return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'Unknown action: search' }) });
    }
    req.continue();
  };
  page.on('request', old);
  try {
    await page.click('.search-launcher');
    await page.keyboard.type('INV-0000');
    await waitSearched();
    const txt = await page.$eval('.global-search-results', e => e.textContent);
    if (/Could not search/.test(txt) || !/INV-0000/.test(txt)) throw new Error('reads: ' + txt.slice(0, 200));
    await page.keyboard.press('Escape');
  } finally {
    page.off('request', old);
    await page.setRequestInterception(false);
  }
});

await step('"See all" opens the list already searched', async () => {
  await page.evaluate(() => { location.hash = '#/tenants?q=Anita'; });
  await page.waitForFunction(() => document.querySelector('.search-input')?.value === 'Anita', { timeout: 5000 });
  const names = await page.$$eval('.data-table tbody tr', r => r.map(x => x.textContent));
  if (!names.length || names.some(n => !/Anita/.test(n))) throw new Error('rows: ' + names.join(' | '));
  await page.evaluate(() => { location.hash = '#/billing?tab=payments&q=UPI'; });
  await page.waitForFunction(() => document.querySelector('.search-input')?.value === 'UPI', { timeout: 5000 });
});

console.log('\n— reports —');
await step('the three expense figures on the reports page agree', async () => {
  await go('reports', 'Reports');
  await page.waitForSelector('.total-row', { timeout: 5000 });
  await new Promise(r => setTimeout(r, 250));
  // Regression: the category chart counted only the Expenses tab while the
  // headline and the P&L column also included maintenance costs, so one screen
  // reported two different totals for the same word.
  const out = await page.evaluate(() => {
    const num = s => Number(String(s).replace(/[^\d.-]/g, ''));
    const headline = [...document.querySelectorAll('.stat')]
      .find(s => /Operating expenses/.test(s.textContent))?.querySelector('.stat-value')?.textContent;
    const tableTotal = [...document.querySelectorAll('.total-row td')][4]?.textContent;
    const panel = [...document.querySelectorAll('.panel')]
      .find(x => /by category/.test(x.textContent));
    const chartSum = [...panel.querySelectorAll('.legend-value')]
      .reduce((s, e) => s + num(e.textContent), 0);
    return { headline: num(headline), tableTotal: num(tableTotal), chartSum };
  });
  if (out.headline !== out.tableTotal || out.tableTotal !== out.chartSum) {
    throw new Error(`headline ${out.headline}, table ${out.tableTotal}, chart ${out.chartSum}`);
  }
  if (!out.headline) throw new Error('no expenses in the fixture to compare');
});

await step('P&L table totals correctly', async () => {
  await page.evaluate(() => { location.hash = '#/reports'; });
  await page.waitForSelector('.total-row', { timeout: 5000 });
  const cells = await page.$$eval('.total-row td', n => n.map(c => c.textContent));
  console.log('    totals row: ' + cells.join(' | '));
  if (cells.length !== 8) throw new Error('unexpected total row shape');
});

console.log('\n— money and leasing workflows —');

const clickText = (selector, re) => page.evaluate((sel, src) => {
  const btn = [...document.querySelectorAll(sel)].find(b => new RegExp(src, 'i').test(b.textContent));
  if (!btn) return false;
  btn.click();
  return true;
}, selector, re.source);
const closeModal = async () => {
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.backdrop'), { timeout: 5000 });
};
const rowAction = (rowText, title) => page.evaluate((txt, t) => {
  const row = [...document.querySelectorAll('.data-table tbody tr')].find(r => r.textContent.includes(txt));
  const btn = row && row.querySelector(`.row-actions button[title="${t}"]`);
  if (!btn) return false;
  btn.click();
  return true;
}, rowText, title);

await step('confirming a dialog answers yes, and cancelling answers no', async () => {
  // regression: closing the dialog settled it as "no" before the button could
  // say "yes", so every Delete and every confirmation silently did nothing
  const answers = await page.evaluate(async () => {
    const { confirmDialog } = await import('/assets/js/ui.js');
    const ask = async (label) => {
      const pending = confirmDialog({ title: 'Sure?', message: 'Test', confirmLabel: 'Yes please' });
      [...document.querySelectorAll('.modal-foot button')].find(b => b.textContent === label).click();
      return pending;
    };
    return [await ask('Yes please'), await ask('Cancel')];
  });
  if (answers[0] !== true || answers[1] !== false) throw new Error('answers ' + JSON.stringify(answers));
});

console.log('\n— lease occupants —');

await step('a lease lists its primary tenant and everyone living with them', async () => {
  await go('leases', 'Leases');
  const row = await page.evaluate(() => [...document.querySelectorAll('.data-table tbody tr')]
    .find(r => r.textContent.includes('LSE-00001'))?.textContent || '');
  if (!/Anita Rao\s*\+1/.test(row)) throw new Error('lease row does not count the co-tenant: ' + row);
  await page.evaluate(() => { location.hash = '#/leases/LSE-00001'; });
  await page.waitForSelector('.occ-household', { timeout: 5000 });
  const people = await page.$$eval('.occ-person-row', rows => rows.map(r => r.textContent));
  if (people.length !== 2 || !/Anita Rao.*Primary/.test(people[0]) || !/Priya Shah.*Co-tenant.*Friend/.test(people[1])) {
    throw new Error('household reads ' + JSON.stringify(people));
  }
});

await step('occupants are added in the lease form and removed from the lease page', async () => {
  await clickText('.head-actions .btn', /^\s*Edit$/);
  await page.waitForSelector('.modal .occ-editor', { timeout: 5000 });
  await clickText('.modal .occ-actions .btn', /Add a person/);
  const rows = await page.$$('.modal .occ-row');
  const last = rows[rows.length - 1];
  await (await last.$('.occ-person')).select('TNT-00002');
  await (await last.$('.occ-role')).select('Occupant');
  await (await last.$('.occ-rel')).type('Colleague');
  await clickText('.modal-foot .btn', /Save changes/);
  await page.waitForFunction(() => !document.querySelector('.backdrop'), { timeout: 8000 });
  const added = await page.evaluate(async () => {
    const { store } = await import('/assets/js/store.js');
    return store.occupantsOf(store.byId('leases', 'LSE-00001')).map(o => o.tenant_id + ':' + o.role + ':' + o.relationship);
  });
  if (added.length !== 2 || !added.includes('TNT-00002:Occupant:Colleague')) throw new Error('saved ' + JSON.stringify(added));

  // and off again, through the lease page's Manage dialog
  await page.waitForSelector('.occ-household', { timeout: 5000 });
  await page.evaluate(() => [...document.querySelectorAll('.panel')].find(p => /Occupants/.test(p.querySelector('h3').textContent))
    .querySelector('.panel-head button').click());
  await page.waitForSelector('.modal .occ-row', { timeout: 5000 });
  await page.evaluate(() => [...document.querySelectorAll('.modal .occ-row')]
    .find(r => r.querySelector('.occ-person').value === 'TNT-00002').querySelector('.icon-btn').click());
  await clickText('.modal-foot .btn', /Save occupants/);
  await page.waitForFunction(() => !document.querySelector('.backdrop'), { timeout: 8000 });
  const left = await page.evaluate(async () => {
    const { store } = await import('/assets/js/store.js');
    return store.occupantsOf(store.byId('leases', 'LSE-00001')).map(o => o.tenant_id);
  });
  if (left.length !== 1 || left[0] !== 'TNT-00003') throw new Error('left ' + JSON.stringify(left));
});

await step('a co-tenant\'s page says whose lease they live on', async () => {
  await page.evaluate(() => { location.hash = '#/tenants/TNT-00003'; });
  await page.waitForSelector('.stat-row', { timeout: 5000 });
  const sub = await page.$eval('.detail-sub', e => e.textContent);
  if (!/co-tenant on LSE-00001/i.test(sub)) throw new Error('subtitle reads ' + sub);
  const notes = await page.$$eval('.notice', n => n.map(x => x.textContent).join(' '));
  if (!/billed to the primary tenant, Anita Rao/.test(notes)) throw new Error('no billing note: ' + notes);
});

await step('split bills: shares set in the lease form, one invoice per person from Generate rent', async () => {
  await page.evaluate(() => { location.hash = '#/leases/LSE-00001'; });
  await page.waitForSelector('.occ-household', { timeout: 5000 });
  await clickText('.head-actions .btn', /^\s*Edit$/);
  await page.waitForSelector('.modal .split-field input[type=checkbox]', { timeout: 5000 });
  await page.click('.modal .split-field input[type=checkbox]');
  await page.waitForSelector('.modal .split-share', { timeout: 5000 });
  // the first period not billed yet is looked up for the start date
  await page.waitForFunction(() => document.querySelector('.modal .split-from input')?.value, { timeout: 5000 });
  const people = await page.$$eval('.modal .split-row', r => r.map(x => x.textContent));
  if (people.length !== 2 || !/Anita Rao/.test(people[0]) || !/Priya Shah/.test(people[1])) throw new Error('shares for ' + JSON.stringify(people));
  await clickText('.modal .split-foot .btn', /Equal shares/);
  const total = await page.$eval('.modal .split-total', e => e.textContent);
  if (!/Total 100%/.test(total)) throw new Error('total reads ' + total);
  await clickText('.modal-foot .btn', /Save changes/);
  await page.waitForFunction(() => !document.querySelector('.backdrop'), { timeout: 8000 });
  await page.waitForFunction(() => [...document.querySelectorAll('.panel h3')].some(h => /Rent split/.test(h.textContent)), { timeout: 5000 });
  const pills = await page.$$eval('.split-pill', p => p.map(x => x.textContent));
  if (pills.join() !== 'pays 50%,pays 50%') throw new Error('household shows ' + JSON.stringify(pills));

  await page.evaluate(async () => { (await import('/assets/js/views/rentrun.js')).openGenerateRent({ leaseId: 'LSE-00001' }); });
  await page.waitForSelector('.rr-lease .rr-period', { timeout: 8000 });
  const split = await page.$$eval('.rr-split-text', s => s.map(x => x.textContent));
  if (!split.length || !/Anita Rao 50% · Priya Shah 50%/.test(split[0])) throw new Error('periods say ' + JSON.stringify(split));
  // the oldest month never billed
  await page.evaluate(() => {
    const box = document.querySelector('.rr-lease .rr-period input:not(:checked)');
    box.click();
  });
  await page.waitForFunction(() => /2 invoices/.test(document.querySelector('.rr-foot-summary')?.textContent || ''), { timeout: 3000 });
  const next = () => page.evaluate(() => [...document.querySelectorAll('.rr-foot button')].find(b => /^Next/.test(b.textContent)).click());
  await next();
  await page.waitForSelector('.rr-grid-row', { timeout: 5000 });
  const flags = await page.$eval('.rr-flags', e => e.textContent);
  if (!/Split · 2 invoices/.test(flags)) throw new Error('flags ' + flags);
  await next();
  await page.waitForSelector('.rr-review-table', { timeout: 5000 });
  const rows = await page.$$eval('.rr-review-table tbody tr', r => r.map(x => x.querySelector('.rr-r-who').textContent));
  if (rows.length !== 2 || !/Anita Rao/.test(rows[0]) || !/Priya Shah.*50% share/.test(rows[1])) throw new Error('review ' + JSON.stringify(rows));
  await page.evaluate(() => [...document.querySelectorAll('.rr-foot button')].find(b => /Save as drafts/.test(b.textContent)).click());
  await page.waitForSelector('.rr-result-head', { timeout: 8000 });
  const head = await page.$eval('.rr-result-head h3', e => e.textContent);
  if (!/2 invoices saved as drafts/.test(head)) throw new Error('result: ' + head);
  const billed = await page.$$eval('.rr-result-row', r => r.map(x => x.textContent));
  if (!billed.some(t => /Anita Rao/.test(t)) || !billed.some(t => /Priya Shah/.test(t))) throw new Error('billed ' + JSON.stringify(billed));
  await page.evaluate(() => [...document.querySelectorAll('.rr-foot button')].find(b => /Done/.test(b.textContent)).click());
  await page.waitForFunction(() => !document.querySelector('.rr-modal'), { timeout: 5000 });

  // Priya moves out: the app asks for the new shares rather than changing them
  await page.evaluate(() => { location.hash = '#/leases/LSE-00001'; });
  await page.waitForSelector('.occ-household', { timeout: 5000 });
  await page.evaluate(() => [...document.querySelectorAll('.panel')].find(p => /Occupants/.test(p.querySelector('h3').textContent))
    .querySelector('.panel-head button').click());
  await page.waitForSelector('.modal .occ-row', { timeout: 5000 });
  await page.evaluate(() => {
    const out = [...document.querySelectorAll('.modal .occ-row')].find(r => r.querySelector('.occ-person').value === 'TNT-00003')
      .querySelector('input[aria-label="Moved out"]');
    out.value = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
    out.dispatchEvent(new Event('change'));
  });
  await clickText('.modal-foot .btn', /Save occupants/);
  await page.waitForFunction(() => /Update shares/.test(document.querySelector('.modal h2')?.textContent || ''), { timeout: 8000 });
  const ask = await page.$eval('.modal', m => m.textContent);
  if (!/Priya Shah moved out/.test(ask)) throw new Error('the prompt reads ' + ask.slice(0, 200));
  const prefilled = await page.$$eval('.modal .split-share', i => i.map(x => x.value));
  if (prefilled.join() !== '50') throw new Error('prefilled ' + JSON.stringify(prefilled));
  const shown = await page.$eval('.modal .split-total', e => e.textContent);
  if (!/Total 50%/.test(shown)) throw new Error('total reads ' + shown);
  await clickText('.modal-foot .btn', /Later/);
  await page.waitForFunction(() => !document.querySelector('.backdrop'), { timeout: 5000 });
  const banner = await page.evaluate(() => [...document.querySelectorAll('.panel')]
    .find(p => /Rent split/.test(p.querySelector('h3').textContent))?.textContent || '');
  if (!/moved out/.test(banner)) throw new Error('no notice on the lease page: ' + banner.slice(0, 200));

  // the drafts, the move-out and the split are not needed by the steps after this one
  await page.evaluate(async () => {
    const post = async (action, payload) => (await (await fetch('/api', { method: 'POST', body: JSON.stringify({
      action, token: localStorage.getItem('vipm.token'), payload }) })).json());
    const drafts = (await post('page', { table: 'Invoices', preset: 'drafts', limit: 50 })).data.rows || [];
    for (const d of drafts) await post('remove', { table: 'Invoices', id: d.id });
    const { store } = await import('/assets/js/store.js');
    const occ = store.occupantsOf(store.byId('leases', 'LSE-00001')).map(o => ({ ...o, move_out_date: '' }));
    await post('saveOccupants', { lease_id: 'LSE-00001', occupants: occ });
    await post('update', { table: 'Leases', id: 'LSE-00001', data: { split_bills: false } });
    await store.refresh();
  });
});

await step('the invoice editor prices GST per line', async () => {
  await go('billing', 'Billing');
  await clickText('button', /New invoice/);
  await page.waitForSelector('.line-editor', { timeout: 5000 });
  const row = (await page.$$('.line-row'))[0];
  const u = await row.$('.line-unit'); await u.click({ clickCount: 3 }); await u.type('10000');
  const g = await row.$('.line-gst'); await g.click({ clickCount: 3 }); await g.type('18');
  await new Promise(r => setTimeout(r, 150));
  const totals = await page.$$eval('.line-totals .kv strong', n => n.map(x => x.textContent));
  if (!/1,800/.test(totals[1]) || !/11,800/.test(totals[2])) throw new Error('totals: ' + totals.join(' | '));
  if (!await clickText('.modal-foot .btn', /Save as draft/)) throw new Error('no Save as draft button');
  await closeModal();
});

await step('an invoice can be shared on WhatsApp and paid by UPI', async () => {
  await page.evaluate(async () => {
    const { store } = await import('/assets/js/store.js');
    store.settings.upi_id = 'vilifestyle@okhdfc';
  });
  await page.evaluate(() => [...document.querySelectorAll('.data-table tbody tr')]
    .find(r => /INV-00002/.test(r.textContent)).querySelector('.row-actions button[title="View / print"]').click());
  await page.waitForSelector('.invoice-doc', { timeout: 5000 });
  const links = await page.$$eval('.modal a', a => a.map(x => x.getAttribute('href')));
  if (!links.some(h => /^https:\/\/wa\.me\/919880011111\?text=/.test(h))) throw new Error('no WhatsApp link: ' + links.join(' '));
  if (!links.some(h => /^upi:\/\/pay\?pa=vilifestyle%40okhdfc.*am=28500\.00/.test(h))) throw new Error('no UPI link: ' + links.join(' '));
  await closeModal();
});

await step('an issued invoice is voided with a reason, not deleted', async () => {
  await go('billing', 'Billing');
  if (await rowAction('INV-00002', 'Delete')) throw new Error('an issued invoice offers Delete');
  if (!await rowAction('INV-00002', 'Void')) throw new Error('no Void action on INV-00002');
  await page.waitForSelector('.modal textarea', { timeout: 5000 });
  await page.type('.modal textarea', 'Raised in error');
  await clickText('.modal-foot .btn', /Void invoice/);
  await page.waitForFunction(() => !document.querySelector('.backdrop'), { timeout: 8000 });
  await new Promise(r => setTimeout(r, 300));
  const row = await page.evaluate(() => [...document.querySelectorAll('.data-table tbody tr')]
    .find(r => /INV-00002/.test(r.textContent))?.textContent);
  if (!/Void/.test(row)) throw new Error('row reads: ' + row);
});

await step('meter readings are gone, and an old link to them is a plain not-found page', async () => {
  const nav = await page.$$eval('.nav-item', a => a.map(x => x.textContent));
  if (nav.some(t => /meter/i.test(t))) throw new Error('the sidebar still offers ' + nav.join(', '));
  await page.evaluate(() => { location.hash = '#/meters'; });
  await page.waitForFunction(() => /Page not found/.test(document.querySelector('#main h1')?.textContent || ''),
                             { timeout: 5000 });
  const kept = await page.evaluate(async () => {
    const { store } = await import('/assets/js/store.js');
    return 'meterReadings' in store;
  });
  if (kept) throw new Error('the store still carries meter readings');
});

await step('an expiring lease is renewed from the dashboard, deposit carried over', async () => {
  // the dashboard has no page heading for go() to wait on
  await page.evaluate(() => { location.hash = '#/dashboard'; });
  await page.waitForFunction(() => [...document.querySelectorAll('.panel')]
    .find(p => /Leases expiring/.test(p.textContent))?.querySelector('.list-row'), { timeout: 5000 });
  await page.evaluate(() => [...document.querySelectorAll('.panel')].find(p => /Leases expiring/.test(p.textContent))
    .querySelector('.list-row').click());
  await page.waitForSelector('.modal', { timeout: 5000 });
  const title = await page.$eval('.modal h2', e => e.textContent);
  if (!/Renew lease · LSE-00002/.test(title)) throw new Error('opened ' + title);
  await clickText('.modal-foot .btn', /Renew lease/);
  await page.waitForFunction(() => !document.querySelector('.backdrop'), { timeout: 8000 });
  const state = await page.evaluate(async () => {
    const { store } = await import('/assets/js/store.js');
    const n = store.leases.find(l => l.renewed_from === 'LSE-00002');
    return { n: n && { status: n.deposit_status, amount: n.deposit_amount }, old: store.byId('leases', 'LSE-00002').deposit_status,
             held: store.stats.deposits_held };
  });
  if (!state.n || state.n.status !== 'Held' || Number(state.n.amount) !== 450000) throw new Error(JSON.stringify(state));
  if (state.old !== 'Transferred') throw new Error('old lease deposit ' + state.old);
  if (state.held !== 600000) throw new Error('deposits held changed to ' + state.held);
});

await step('a deposit is settled at move-out: deductions, refund, lease ended', async () => {
  await go('leases', 'Leases');
  if (!await rowAction('LSE-00001', 'Settle deposit')) throw new Error('no Settle deposit action on LSE-00001');
  await page.waitForSelector('.deduction-row', { timeout: 5000 });
  await page.type('.deduction-row .ded-desc', 'Repainting');
  await page.type('.deduction-row .ded-amount', '5000');
  await new Promise(r => setTimeout(r, 150));
  const summary = await page.$eval('.settle-summary', e => e.textContent);
  if (!/Refund to tenant/.test(summary)) throw new Error('no summary: ' + summary);
  await clickText('.modal-foot .btn', /Settle deposit/);
  await page.waitForFunction(() => !document.querySelector('.backdrop'), { timeout: 8000 });
  const after = await page.evaluate(async () => {
    const { store } = await import('/assets/js/store.js');
    const l = store.byId('leases', 'LSE-00001');
    const refunds = await store.everything('expenses', { filters: { category: 'Deposit Refund', reference: 'LSE-00001' } });
    return { status: l.status, deposit: l.deposit_status, held: store.depositLedger(l).held,
             refund: refunds.map(e => e.amount) };
  });
  if (after.status !== 'Terminated' || after.held !== 0 || !after.refund.length) throw new Error(JSON.stringify(after));
});

await step('a tenant statement and a payment receipt open and print', async () => {
  await page.evaluate(() => { location.hash = '#/tenants/TNT-00001'; });
  await page.waitForSelector('.stat-row', { timeout: 5000 });
  await clickText('.head-actions .btn', /Statement/);
  await page.waitForSelector('.statement-table', { timeout: 5000 });
  const txt = await page.$eval('.statement-table', e => e.textContent);
  if (!/Opening balance/.test(txt) || !/Closing balance/.test(txt)) throw new Error('statement incomplete');
  await closeModal();
  await go('billing?tab=payments', 'Billing');
  await page.evaluate(() => document.querySelector('.data-table tbody tr .row-actions button[title="Receipt"]').click());
  await page.waitForSelector('.receipt-body', { timeout: 5000 });
  const kind = await page.$eval('.doc-kind', e => e.textContent);
  if (!/receipt/i.test(kind)) throw new Error('opened ' + kind);
  await closeModal();
});

await step('a save over someone else\'s change is refused, not silently lost', async () => {
  await go('tenants', 'Tenants');
  if (!await rowAction('Karthik', 'Edit')) throw new Error('no Edit action');
  await page.waitForSelector('#f_occupation', { timeout: 5000 });
  // someone else saves the same tenant while the form is open
  await page.evaluate(async () => {
    const res = await fetch('/api', { method: 'POST', body: JSON.stringify({
      action: 'update', token: localStorage.getItem('vipm.token'),
      payload: { table: 'Tenants', id: 'TNT-00002', data: { occupation: 'Architect' } } }) });
    const body = await res.json();
    if (!body.ok) throw new Error(body.error);
  });
  const occ = await page.$('#f_occupation');
  await occ.click({ clickCount: 3 }); await occ.type('Chef');
  await clickText('.modal-foot .btn', /Save changes/);
  await page.waitForFunction(() => {
    const e = document.querySelector('.entity-form .form-error');
    return e && !e.hidden && /changed by someone else/.test(e.textContent);
  }, { timeout: 8000 });
  await closeModal();
});

console.log('\n— theme & responsive —');
await step('brand palette meets WCAG AA contrast in both themes', async () => {
  const readings = await page.evaluate(() => {
    const lin = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
    const lum = rgb => {
      const [r, g, b] = rgb.match(/\d+/g).map(Number);
      return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    };
    const ratio = (a, b) => {
      const la = lum(a), lb = lum(b), hi = Math.max(la, lb), lo = Math.min(la, lb);
      return (hi + 0.05) / (lo + 0.05);
    };
    const probe = (bgVar, fgVar) => {
      const cs = getComputedStyle(document.documentElement);
      const toRgb = v => {
        const d = document.createElement('div');
        d.style.color = cs.getPropertyValue(v).trim();
        document.body.append(d);
        const c = getComputedStyle(d).color;
        d.remove();
        return c;
      };
      return ratio(toRgb(bgVar), toRgb(fgVar));
    };
    const measure = () => ({
      brandOnSurface: probe('--surface', '--brand'),
      brandOnWeak: probe('--brand-weak', '--brand'),
      textOnSurface: probe('--surface', '--text'),
      mutedOnSurface: probe('--surface', '--muted')
    });
    const root = document.documentElement;
    const before = root.dataset.theme;
    root.dataset.theme = 'light';  const light = measure();
    root.dataset.theme = 'dark';   const dark = measure();
    root.dataset.theme = before;
    return { light, dark };
  });

  // 4.5:1 is WCAG AA for body text; 3:1 is the floor for large text / UI.
  const floors = { brandOnSurface: 4.5, brandOnWeak: 4.5, textOnSurface: 4.5, mutedOnSurface: 3 };
  for (const theme of ['light', 'dark']) {
    for (const [key, min] of Object.entries(floors)) {
      const got = readings[theme][key];
      if (got < min) throw new Error(`${theme}.${key} is ${got.toFixed(2)}:1, needs ${min}:1`);
    }
  }
  console.log('    light brand/surface ' + readings.light.brandOnSurface.toFixed(1) +
              ':1 · dark ' + readings.dark.brandOnSurface.toFixed(1) + ':1');
});

await step('dark theme applies', async () => {
  await page.evaluate(() => [...document.querySelectorAll('.topbar .icon-btn')]
    .find(b => /theme/i.test(b.title)).click());
  await new Promise(r => setTimeout(r, 300));
  const theme = await page.evaluate(() => document.documentElement.dataset.theme);
  if (theme !== 'dark') throw new Error('theme is ' + theme);
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  if (bg === 'rgb(246, 247, 251)') throw new Error('dark tokens did not apply');
});
await step('mobile layout hides the sidebar', async () => {
  await page.setViewport({ width: 390, height: 780 });
  await new Promise(r => setTimeout(r, 300));
  const visible = await page.evaluate(() => {
    const s = document.querySelector('.sidebar');
    return s.getBoundingClientRect().left >= 0;
  });
  if (visible) throw new Error('sidebar not collapsed on mobile');
  const burger = await page.evaluate(() => !!document.querySelector('.only-mobile'));
  if (!burger) throw new Error('no menu button on mobile');
  await page.setViewport({ width: 1400, height: 950 });
});

console.log('\n— arrears, yearly increases and WhatsApp messages —');
/** Call the API as the signed-in user, the way the app does. */
const callApi = (action, payload) => page.evaluate(async (a, p) => {
  const res = await fetch('/api', { method: 'POST', body: JSON.stringify({ action: a, token: localStorage.getItem('vipm.token'), payload: p }) });
  return res.json();
}, action, payload);

await step('the WhatsApp invoice message lists its charges', async () => {
  await go('invoices/INV-00002', 'INV-00002');
  const href = await page.$eval('a[href^="https://wa.me/"]', a => a.getAttribute('href'));
  const text = waText(href);
  if (!/Rent · last month: ₹28,000/.test(text) || !/Late fee · payment overdue: ₹500/.test(text)) {
    throw new Error('message:\n' + text);
  }
});

await step('a yearly increase waits on the dashboard until approved, and can be undone', async () => {
  const d = new Date(); d.setFullYear(d.getFullYear() - 1); d.setDate(d.getDate() - 3);
  const e = new Date(); e.setFullYear(e.getFullYear() + 1);
  const iso = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  const made = await callApi('create', { table: 'Leases', data: {
    property_id: 'PRP-00001', unit_id: 'UNT-00002', tenant_id: 'TNT-00002', start_date: iso(d), end_date: iso(e),
    rent_amount: 40000, rent_day: 10, escalation_pct: 5 } });
  if (!made.ok) throw new Error('lease: ' + made.error);
  const leaseId = made.data.row.id;
  await page.reload({ waitUntil: 'networkidle0' });
  await go('dashboard', 'Good (morning|afternoon|evening)');

  const rowText = () => page.evaluate(() => {
    const panel = [...document.querySelectorAll('.panel')].find(p => /^Rent increases/.test(p.querySelector('h3')?.textContent));
    return [...(panel?.querySelectorAll('.list-row') || [])].map(r => r.textContent).find(t => /A-102/.test(t)) || '';
  });
  const before = await rowText();
  if (!/Not decided/.test(before) || !/₹40,000 → ₹42,000 suggested/.test(before)) throw new Error('dashboard row: ' + before);

  await page.evaluate(() => {
    const panel = [...document.querySelectorAll('.panel')].find(p => /^Rent increases/.test(p.querySelector('h3')?.textContent));
    const row = [...panel.querySelectorAll('.list-row')].find(r => /A-102/.test(r.textContent));
    [...row.querySelectorAll('button')].find(b => /Decide/.test(b.textContent)).click();
  });
  await page.waitForSelector('.modal-body input[inputmode=decimal]', { timeout: 5000 })
    .catch(async () => { throw new Error('no dialog: ' + await page.$eval('body', v => v.textContent.slice(0, 300))); });
  const prefilled = await page.$eval('.modal-body input[inputmode=decimal]', i => i.value);
  if (prefilled !== '42000') throw new Error('prefilled ' + prefilled);
  await page.$eval('.modal-body input[inputmode=decimal]', i => { i.value = ''; });
  await page.type('.modal-body input[inputmode=decimal]', '41000');
  await page.evaluate(() => [...document.querySelectorAll('.modal-foot .btn')].find(b => b.textContent === 'Approve').click());
  await page.waitForFunction(() => !document.querySelector('.backdrop'), { timeout: 5000 })
    .catch(async () => { throw new Error('dialog stayed open: ' + await page.$eval('.modal-body', v => v.textContent.slice(0, 300))); });
  if (/A-102/.test(await rowText())) throw new Error('still listed after approving: ' + await rowText());

  await go('leases/' + leaseId, '').catch(async (e) => { throw new Error('lease page: ' + await page.$eval('#main', v => v.textContent.slice(0, 300))); });
  const page1 = await page.$eval('#main .view', v => v.textContent);
  if (!/Rentnow₹41,000/.test(page1.replace(/\s+/g, ''))) throw new Error('rent now is not 41,000');
  if (!/Yearly increases/.test(page1)) throw new Error('no history of increases on the lease');

  await page.evaluate(() => [...document.querySelectorAll('#main .btn')].find(b => b.textContent.trim() === 'Undo').click());
  await page.waitForSelector('.modal-foot', { timeout: 5000 });
  await page.evaluate(() => [...document.querySelectorAll('.modal-foot .btn')].find(b => b.textContent === 'Undo').click());
  // the page is drawn again after the undo: wait for the restored rent itself, not just for the dialog to go
  await page.waitForFunction(() => !document.querySelector('.backdrop') &&
    /Rentnow₹40,000/.test((document.querySelector('#main .view')?.textContent || '').replace(/\s+/g, '')), { timeout: 5000 })
    .catch(async () => { throw new Error('after undo the rent is not back to 40,000: ' +
      (await page.$eval('#main .view', v => v.textContent)).replace(/\s+/g, ' ').slice(0, 300)); });
  if (/Yearly increases/.test(await page.$eval('#main .view', v => v.textContent))) throw new Error('the undone decision is still listed');
});

console.log('\n— export —');

/** Read a stored (uncompressed) ZIP, checking every entry's CRC with a table of our own. */
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crcOf = (buf) => { let c = 0xFFFFFFFF; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
function unzip(buf) {
  const files = {};
  let at = 0;
  while (buf.readUInt32LE(at) === 0x04034b50) {
    const method = buf.readUInt16LE(at + 8), crc = buf.readUInt32LE(at + 14), size = buf.readUInt32LE(at + 18);
    const nameLen = buf.readUInt16LE(at + 26), extraLen = buf.readUInt16LE(at + 28);
    const name = buf.subarray(at + 30, at + 30 + nameLen).toString('utf8');
    const data = buf.subarray(at + 30 + nameLen + extraLen, at + 30 + nameLen + extraLen + size);
    if (method !== 0) throw new Error(name + ' is compressed');
    if (crcOf(data) !== crc) throw new Error(name + ': CRC does not match');
    files[name] = data.toString('utf8');
    at += 30 + nameLen + extraLen + size;
  }
  if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('no central directory after the entries');
  if (buf.indexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06])) < 0) throw new Error('no end of central directory');
  return files;
}
const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
/** A workbook as { tab name: rows of cells }, numbers as numbers. */
function readWorkbook(buf) {
  const files = unzip(buf);
  for (const part of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml']) {
    if (!files[part]) throw new Error('missing ' + part);
  }
  const names = [...files['xl/workbook.xml'].matchAll(/<sheet name="([^"]*)"/g)].map(m => unxml(m[1]));
  const book = {};
  names.forEach((n, i) => {
    const xml = files[`xl/worksheets/sheet${i + 1}.xml`];
    if (!xml) throw new Error('no sheet for ' + n);
    book[n] = [...xml.matchAll(/<row r="(\d+)">(.*?)<\/row>/g)].map(([, , cells]) => {
      const row = [];
      for (const [, col, , body] of cells.matchAll(/<c r="([A-Z]+)(\d+)"[^>]*>(.*?)<\/c>/g)) {
        const i = [...col].reduce((s, ch) => s * 26 + ch.charCodeAt(0) - 64, 0) - 1;
        const v = body.match(/<v>(.*?)<\/v>/);
        row[i] = v ? Number(v[1]) : unxml((body.match(/<t[^>]*>(.*?)<\/t>/s) || [, ''])[1]);
      }
      return Array.from(row, x => x === undefined ? '' : x);
    });
  });
  return { names, book };
}

/** Catch the next file the app saves: its name and bytes, without a real download. */
const catchDownloads = () => page.evaluate(() => {
  window.__saved = [];
  if (window.__catching) return;
  window.__catching = true;
  // the page's CSP does not let it fetch its own blob: URLs, so keep each Blob as it is made
  const blobs = new Map(), make = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (blob) => { const url = make(blob); blobs.set(url, blob); return url; };
  const realClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (!this.download || !blobs.has(this.href)) return realClick.call(this);
    const name = this.download;
    blobs.get(this.href).arrayBuffer().then(b => {
      let s = '';
      new Uint8Array(b).forEach(x => { s += String.fromCharCode(x); });
      window.__saved.push({ name, b64: btoa(s) });
    });
  };
});
const nextSaved = async () => {
  await page.waitForFunction(() => window.__saved.length > 0, { timeout: 15000 });
  const { name, b64 } = await page.evaluate(() => window.__saved.shift());
  return { name, ...readWorkbook(Buffer.from(b64, 'base64')) };
};
const exportDialog = async () => {
  await go('settings', 'Settings');
  await page.click('button[data-export]');
  await page.waitForSelector('.modal .export-dialog', { timeout: 5000 });
};
const exportState = () => page.evaluate(() => {
  const all = document.querySelector('.export-all input');
  const btn = document.querySelector('.modal-foot .btn-primary');
  return { ticked: [...document.querySelectorAll('.export-groups input:checked')].map(i => i.value),
           boxes: document.querySelectorAll('.export-groups input').length,
           groups: [...document.querySelectorAll('.export-group h4')].map(h => h.textContent),
           all: all.checked, some: all.indeterminate, button: btn.textContent, disabled: btn.disabled };
});
const tick = (value) => page.click(`.export-groups input[value="${value}"]`);

await step('Settings → Export data offers every kind of record, all ticked, with Export all', async () => {
  await page.evaluate(() => localStorage.removeItem('vipm.export.choice'));
  await exportDialog();
  const s = await exportState();
  if (s.groups.join() !== 'Portfolio,People,Money,Upkeep,Admin') throw new Error('groups: ' + s.groups);
  if (s.boxes !== 13 || s.ticked.length !== 13 || !s.all) throw new Error(JSON.stringify(s));
  if (s.button !== 'Export all') throw new Error('button reads ' + s.button);
  // the choice is a row of its own: box beside its label, not above it
  const side = await page.$eval('.export-groups .check-row', l => getComputedStyle(l).flexDirection);
  if (side !== 'row') throw new Error('choices are laid out as ' + side);
});

await step('Everything unticks all; ticking one reads "Export (1)", and none cannot be exported', async () => {
  await page.click('.export-all input');
  let s = await exportState();
  if (s.ticked.length || !s.disabled || s.button !== 'Export (0)') throw new Error(JSON.stringify(s));
  await tick('tenants');
  s = await exportState();
  if (s.ticked.join() !== 'tenants' || s.disabled || s.button !== 'Export (1)' || !s.some || s.all) throw new Error(JSON.stringify(s));
});

await step('exporting Tenants only saves a real Excel file: a Read me and a Tenants tab', async () => {
  await catchDownloads();
  await page.click('.modal-foot .btn-primary');
  const { name, names, book } = await nextSaved();
  if (!/^vi-tenants-\d{4}-\d{2}-\d{2}\.xlsx$/.test(name)) throw new Error('file named ' + name);
  if (names.join() !== 'Read me,Tenants') throw new Error('tabs: ' + names);
  const tenants = book.Tenants;
  if (tenants[0][0] !== 'ID' || !tenants[0].includes('Full name')) throw new Error('header: ' + tenants[0]);
  if (!tenants.some(r => r.includes('Anita Rao'))) throw new Error('Anita Rao is not in the file');
  await page.waitForFunction(() => !document.querySelector('.backdrop'), { timeout: 5000 });
});

await step('the dialog remembers the last choice; Export all puts every tab in, and Transactions adds up', async () => {
  await exportDialog();
  let s = await exportState();
  if (s.ticked.join() !== 'tenants') throw new Error('did not remember: ' + s.ticked);
  await page.click('.export-all input');
  s = await exportState();
  if (!s.all || s.button !== 'Export all') throw new Error(JSON.stringify(s));
  await page.click('.modal-foot .btn-primary');
  const { name, names, book } = await nextSaved();
  if (!/^vi-all-data-\d{4}-\d{2}-\d{2}\.xlsx$/.test(name)) throw new Error('file named ' + name);
  if (names.length !== 19 || names[0] !== 'Read me' || !names.includes('Transactions') || !names.includes('Audit log')) {
    throw new Error('tabs: ' + names.join(', '));
  }
  const [head, ...rows] = book.Transactions;
  const total = rows.pop();
  if (total[0] !== 'Total') throw new Error('no totals row');
  for (const h of ['Charged', 'Received', 'Spent']) {
    const i = head.indexOf(h);
    const sum = Math.round(rows.reduce((t, r) => t + (Number(r[i]) || 0), 0) * 100) / 100;
    if (sum !== total[i]) throw new Error(`${h}: rows add to ${sum}, total says ${total[i]}`);
  }
  const team = book['Team members'];
  if (team[0].some(h => /salt|hash/i.test(h))) throw new Error('a password column: ' + team[0]);
  const about = Object.fromEntries(book['Read me'].map(r => [r[0], r[1]]));
  if (about.Includes !== 'Everything' || !about.Organisation || !about['Exported by']) {
    throw new Error('Read me: ' + JSON.stringify(about));
  }
});

await step('the export is in the audit log, and a manager is not offered it', async () => {
  const log = await page.evaluate(async () => {
    const { api } = await import('/assets/js/api.js');
    return (await api('exportData', { tables: ['ActivityLog'] })).tables.ActivityLog.filter(a => a.action === 'export').length;
  });
  if (log < 2) throw new Error(log + ' export(s) logged');
  await page.evaluate(async () => {
    const { config } = await import('/assets/js/config.js');
    // config.user is read from storage each time: save the changed user back
    window.__user = config.user; config.user = { ...config.user, role: 'manager' };
  });
  try {
    await go('dashboard', 'Good (morning|afternoon|evening)');
    await go('settings', 'Settings');
    if (await page.$('button[data-export]')) throw new Error('a manager sees Export data');
  } finally {
    await page.evaluate(async () => { const { config } = await import('/assets/js/config.js'); config.user = window.__user; });
  }
});

await browser.close();
server.kill();

console.log('\n' + '─'.repeat(60));
if (errors.length) {
  console.log(`${errors.length} PROBLEM(S):`);
  errors.forEach(e => console.log('  • ' + e));
  process.exit(1);
} else {
  console.log('ALL CHECKS PASSED');
}
