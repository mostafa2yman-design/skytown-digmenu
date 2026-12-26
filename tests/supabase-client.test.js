// Unit tests for assets/supabase-client.js. Run with: node --test tests/
// No network: fetch and localStorage are mocked, and the browser file is loaded in a sandbox.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const CLIENT = path.join(__dirname, '..', 'assets', 'supabase-client.js');
// Values created inside the vm sandbox have another prototype, so compare plain JSON copies.
function same(actual, expected) {
  assert.deepStrictEqual(JSON.parse(JSON.stringify(actual)), expected);
}

const URL_OK = 'https://abcdefgh.supabase.co';

function b64url(obj) {
  return Buffer.from(JSON.stringify(obj)).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}
function fakeJwt(role) {
  return b64url({ alg: 'HS256', typ: 'JWT' }) + '.' + b64url({ iss: 'supabase', role: role, iat: 1 }) + '.sig';
}
const ANON = fakeJwt('anon');

function makeSandbox(config) {
  const store = new Map();
  const calls = [];
  const sandbox = {
    SKYOWN_SUPABASE: config,
    calls,
    store,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    },
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    fetch: null
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(CLIENT, 'utf8'), sandbox, { filename: 'supabase-client.js' });
  return sandbox;
}

// responder(url, init) returns {status, body} or throws to simulate a network failure
function mockFetch(sandbox, responder) {
  sandbox.fetch = (url, init) => {
    sandbox.calls.push({ url, init });
    let r;
    try {
      r = responder(url, init);
    } catch (e) {
      return Promise.reject(e);
    }
    const text = r.body === undefined ? '' : (typeof r.body === 'string' ? r.body : JSON.stringify(r.body));
    return Promise.resolve({ ok: r.status >= 200 && r.status < 300, status: r.status, text: () => Promise.resolve(text) });
  };
}

async function rejectionOf(promise) {
  try {
    await promise;
  } catch (e) {
    return e;
  }
  assert.fail('expected a rejection');
}

const VALID = { url: URL_OK, anonKey: ANON };

test('mode is fallback when both values are empty', () => {
  const s = makeSandbox({ url: '', anonKey: '' });
  assert.equal(s.SkyownDb.mode(), 'fallback');
});

test('mode is error when only one value is filled', () => {
  assert.equal(makeSandbox({ url: URL_OK, anonKey: '' }).SkyownDb.mode(), 'error');
  assert.equal(makeSandbox({ url: '', anonKey: ANON }).SkyownDb.mode(), 'error');
});

test('mode is error for a non https URL', () => {
  assert.equal(makeSandbox({ url: 'http://abcdefgh.supabase.co', anonKey: ANON }).SkyownDb.mode(), 'error');
});

test('mode is db for a valid anon JWT and for a publishable key', () => {
  assert.equal(makeSandbox(VALID).SkyownDb.mode(), 'db');
  assert.equal(makeSandbox({ url: URL_OK + '/', anonKey: 'sb_publishable_abc123' }).SkyownDb.mode(), 'db');
});

test('mode is error when the key is a service_role key (JWT or sb_secret_)', () => {
  assert.equal(makeSandbox({ url: URL_OK, anonKey: fakeJwt('service_role') }).SkyownDb.mode(), 'error');
  assert.equal(makeSandbox({ url: URL_OK, anonKey: 'sb_secret_abc123' }).SkyownDb.mode(), 'error');
});

test('mode is error when the JWT role is not anon', () => {
  assert.equal(makeSandbox({ url: URL_OK, anonKey: fakeJwt('authenticated') }).SkyownDb.mode(), 'error');
});

test('rpcAnon sends the anon key in both headers and the JSON body', async () => {
  const s = makeSandbox(VALID);
  mockFetch(s, () => ({ status: 200, body: { session_id: 'x', guest_id: 'y', table_number: '1' } }));
  const out = await s.SkyownDb.rpcAnon('guest_join_table', { p_qr_token: 'abc', p_display_name: 'Mariam' });
  same(out, { session_id: 'x', guest_id: 'y', table_number: '1' });
  const c = s.calls[0];
  assert.equal(c.url, URL_OK + '/rest/v1/rpc/guest_join_table');
  assert.equal(c.init.method, 'POST');
  assert.equal(c.init.headers.apikey, ANON);
  assert.equal(c.init.headers.Authorization, 'Bearer ' + ANON);
  same(JSON.parse(c.init.body), { p_qr_token: 'abc', p_display_name: 'Mariam' });
});

test('PostgREST errors keep their SQLSTATE code and do not expose the key', async () => {
  const s = makeSandbox(VALID);
  mockFetch(s, () => ({ status: 400, body: { code: 'P0002', message: 'table not found', details: null, hint: null } }));
  const err = await rejectionOf(s.SkyownDb.rpcAnon('guest_join_table', { p_qr_token: 'nope', p_display_name: 'a' }));
  assert.equal(err.status, 400);
  assert.equal(err.code, 'P0002');
  assert.ok(!String(err.message).includes(ANON));
});

test('a network failure becomes status 0 without leaking details', async () => {
  const s = makeSandbox(VALID);
  mockFetch(s, () => { throw new Error('getaddrinfo ENOTFOUND secret-host'); });
  const err = await rejectionOf(s.SkyownDb.rpcAnon('guest_table_orders', { p_qr_token: 'x', p_guest_id: 'y' }));
  assert.equal(err.status, 0);
  assert.equal(err.code, 'network');
  assert.ok(!String(err.message).includes('secret-host'));
});

test('requests are refused when the config is not in db mode', async () => {
  const s = makeSandbox({ url: '', anonKey: '' });
  mockFetch(s, () => ({ status: 200, body: [] }));
  const err = await rejectionOf(s.SkyownDb.selectAnon('/rest/v1/menu_categories'));
  assert.equal(err.code, 'not_configured');
  assert.equal(s.calls.length, 0);
});

test('signIn stores a session but never the password', async () => {
  const s = makeSandbox(VALID);
  mockFetch(s, () => ({
    status: 200,
    body: { access_token: 'AT', refresh_token: 'RT', expires_in: 3600, user: { id: 'user-1' } }
  }));
  const session = await s.SkyownDb.signIn('  staff@example.com ', 'hunter2-secret');
  assert.equal(session.user_id, 'user-1');
  assert.equal(JSON.parse(s.calls[0].init.body).email, 'staff@example.com');
  assert.equal(s.calls[0].url, URL_OK + '/auth/v1/token?grant_type=password');
  const stored = s.store.get('skyown-staff-session-v1');
  assert.ok(stored);
  assert.ok(!stored.includes('hunter2-secret'));
  assert.equal(s.SkyownDb.loadSession().access_token, 'AT');
  s.SkyownDb.signOut();
  assert.equal(s.SkyownDb.loadSession(), null);
});

test('staffGet refreshes an expired token before the call', async () => {
  const s = makeSandbox(VALID);
  s.store.set('skyown-staff-session-v1', JSON.stringify({ access_token: 'OLD', refresh_token: 'RT1', expires_at: 0, user_id: 'u' }));
  mockFetch(s, (url) => {
    if (url.includes('grant_type=refresh_token')) return { status: 200, body: { access_token: 'NEW', refresh_token: 'RT2', expires_in: 3600 } };
    return { status: 200, body: [{ display_name: 'Kitchen', role: 'kitchen' }] };
  });
  const rows = await s.SkyownDb.staffGet('/rest/v1/staff_members?select=display_name,role');
  assert.equal(rows[0].role, 'kitchen');
  const last = s.calls[s.calls.length - 1];
  assert.equal(last.init.headers.Authorization, 'Bearer NEW');
  assert.equal(JSON.parse(s.store.get('skyown-staff-session-v1')).refresh_token, 'RT2');
});

test('a 401 triggers one refresh and one retry', async () => {
  const s = makeSandbox(VALID);
  s.store.set('skyown-staff-session-v1', JSON.stringify({ access_token: 'OLD', refresh_token: 'RT1', expires_at: Date.now() + 3600000, user_id: 'u' }));
  let attempts = 0;
  mockFetch(s, (url, init) => {
    if (url.includes('grant_type=refresh_token')) return { status: 200, body: { access_token: 'NEW', refresh_token: 'RT2', expires_in: 3600 } };
    attempts++;
    return init.headers.Authorization === 'Bearer NEW' ? { status: 200, body: [{ id: 1 }] } : { status: 401, body: { message: 'JWT expired' } };
  });
  const rows = await s.SkyownDb.staffGet('/rest/v1/orders?select=id');
  same(rows, [{ id: 1 }]);
  assert.equal(attempts, 2);
});

test('a rejected refresh token ends the session, a network error keeps it', async () => {
  const s = makeSandbox(VALID);
  s.store.set('skyown-staff-session-v1', JSON.stringify({ access_token: 'OLD', refresh_token: 'RT1', expires_at: 0, user_id: 'u' }));
  mockFetch(s, () => ({ status: 400, body: { error: 'invalid_grant' } }));
  const err = await rejectionOf(s.SkyownDb.staffGet('/rest/v1/orders'));
  assert.equal(err.status, 400);
  assert.equal(s.SkyownDb.loadSession(), null);

  s.store.set('skyown-staff-session-v1', JSON.stringify({ access_token: 'OLD', refresh_token: 'RT1', expires_at: 0, user_id: 'u' }));
  mockFetch(s, () => { throw new Error('offline'); });
  const err2 = await rejectionOf(s.SkyownDb.staffGet('/rest/v1/orders'));
  assert.equal(err2.status, 0);
  assert.ok(s.SkyownDb.loadSession());
});

test('staffGet without a session asks for sign-in (401)', async () => {
  const s = makeSandbox(VALID);
  mockFetch(s, () => ({ status: 200, body: [] }));
  const err = await rejectionOf(s.SkyownDb.staffGet('/rest/v1/orders'));
  assert.equal(err.status, 401);
  assert.equal(s.calls.length, 0);
});

test('staffPatch with no returned rows means not allowed (403)', async () => {
  const s = makeSandbox(VALID);
  s.store.set('skyown-staff-session-v1', JSON.stringify({ access_token: 'AT', refresh_token: 'RT', expires_at: Date.now() + 3600000, user_id: 'u' }));
  mockFetch(s, () => ({ status: 200, body: [] }));
  const err = await rejectionOf(s.SkyownDb.staffPatch('order_items', 'id=eq.1', { status: 'ready' }));
  assert.equal(err.status, 403);
  const call = s.calls[0];
  assert.equal(call.init.method, 'PATCH');
  assert.equal(call.init.headers.Prefer, 'return=representation');
});

test('staffRpc posts the arguments to the function with the signed-in token', async () => {
  const s = makeSandbox(VALID);
  s.store.set('skyown-staff-session-v1', JSON.stringify({ access_token: 'AT', refresh_token: 'RT', expires_at: Date.now() + 3600000, user_id: 'u' }));
  mockFetch(s, () => ({ status: 200, body: '"b1c2d3e4-0000-4000-8000-000000000000"' }));
  const out = await s.SkyownDb.staffRpc('staff_open_session', { p_table_id: 'T1' });
  assert.equal(out, 'b1c2d3e4-0000-4000-8000-000000000000');
  const call = s.calls[0];
  assert.equal(call.url, URL_OK + '/rest/v1/rpc/staff_open_session');
  assert.equal(call.init.method, 'POST');
  assert.equal(call.init.headers.Authorization, 'Bearer AT');
  same(JSON.parse(call.init.body), { p_table_id: 'T1' });
});

test('staffRpc errors keep their SQLSTATE code and message', async () => {
  const s = makeSandbox(VALID);
  s.store.set('skyown-staff-session-v1', JSON.stringify({ access_token: 'AT', refresh_token: 'RT', expires_at: Date.now() + 3600000, user_id: 'u' }));
  mockFetch(s, () => ({ status: 400, body: { code: 'P0001', message: 'All tables are busy right now' } }));
  const err = await rejectionOf(s.SkyownDb.staffRpc('staff_open_session', { p_table_id: 'T1' }));
  assert.equal(err.status, 400);
  assert.equal(err.code, 'P0001');
});

test('staffPatch returns the changed rows', async () => {
  const s = makeSandbox(VALID);
  s.store.set('skyown-staff-session-v1', JSON.stringify({ access_token: 'AT', refresh_token: 'RT', expires_at: Date.now() + 3600000, user_id: 'u' }));
  mockFetch(s, () => ({ status: 200, body: [{ id: 'a', status: 'preparing' }] }));
  const rows = await s.SkyownDb.staffPatch('order_items', 'id=eq.a', { status: 'preparing' });
  assert.equal(rows[0].status, 'preparing');
});

test('nextItemStatus moves forward one step and stops at served', () => {
  const { SkyownDb } = makeSandbox(VALID);
  assert.equal(SkyownDb.nextItemStatus('new'), 'preparing');
  assert.equal(SkyownDb.nextItemStatus('preparing'), 'ready');
  assert.equal(SkyownDb.nextItemStatus('ready'), 'served');
  assert.equal(SkyownDb.nextItemStatus('served'), null);
  assert.equal(SkyownDb.nextItemStatus('cancelled'), null);
});

test('orderStatusFrom derives the order status from its items', () => {
  const { SkyownDb } = makeSandbox(VALID);
  const f = (list) => SkyownDb.orderStatusFrom(list);
  assert.equal(f(['new', 'new']), 'new');
  assert.equal(f(['new', 'preparing']), 'preparing');
  assert.equal(f(['ready', 'served']), 'ready');
  assert.equal(f(['ready', 'new']), 'preparing');
  assert.equal(f(['served', 'served']), 'served');
  assert.equal(f(['served', 'cancelled']), 'served');
  assert.equal(f(['cancelled', 'cancelled']), 'cancelled');
  assert.equal(f(['ready', 'ready']), 'ready');
});

test('buildOrderLines accepts good lines and never sends a price', () => {
  const { SkyownDb } = makeSandbox(VALID);
  const id = '11111111-2222-3333-4444-555555555555';
  const lines = SkyownDb.buildOrderLines([{ menu_item_id: id, quantity: 2, name: 'Tea', price: 1 }]);
  same(lines, [{ menu_item_id: id, quantity: 2 }]);
  const withNote = SkyownDb.buildOrderLines([{ menu_item_id: id, quantity: 1, kitchen_note: '  no sugar ' }]);
  same(withNote, [{ menu_item_id: id, quantity: 1, kitchen_note: 'no sugar' }]);
  same(SkyownDb.buildOrderLines([]), []);
});

test('buildOrderLines rejects bad quantities and ids with code 22023', () => {
  const { SkyownDb } = makeSandbox(VALID);
  const id = '11111111-2222-3333-4444-555555555555';
  const bad = [
    [{ menu_item_id: id, quantity: 0 }],
    [{ menu_item_id: id, quantity: 21 }],
    [{ menu_item_id: id, quantity: 1.5 }],
    [{ menu_item_id: 'not-a-uuid', quantity: 1 }],
    [{ menu_item_id: id, quantity: 'abc' }]
  ];
  for (const cart of bad) {
    assert.throws(() => SkyownDb.buildOrderLines(cart), (e) => e.code === '22023');
  }
});

test('buildMenuSections maps items, prices and availability', () => {
  const { SkyownDb } = makeSandbox(VALID);
  const sections = SkyownDb.buildMenuSections([
    {
      source_key: 'hot-drink',
      name_ar: 'مشروبات ساخنة',
      name_en: 'Hot drinks',
      menu_items: [
        { id: 'i1', name_ar: 'شاي', name_en: 'Tea', price_egp: '25.00', subheading: null, description_ar: null, is_available: true },
        { id: 'i2', name_ar: 'قهوة', name_en: 'Coffee', price_egp: '40', subheading: 'تركي', description_ar: 'وصف', is_available: false }
      ]
    },
    { source_key: 'empty', name_ar: 'فاضي', name_en: 'Empty', menu_items: null }
  ]);
  assert.equal(sections.length, 2);
  assert.equal(sections[0].items[0].price, 25);
  assert.equal(sections[0].items[0].available, true);
  assert.equal(sections[0].items[1].available, false);
  assert.equal(sections[0].items[1].subheading, 'تركي');
  same(sections[1].items, []);
});

test('availableSections keeps only available items and drops empty sections', () => {
  const { SkyownDb } = makeSandbox(VALID);
  const built = SkyownDb.buildMenuSections([
    {
      source_key: 'hot-drink', name_ar: 'مشروبات ساخنة', name_en: 'Hot drinks',
      menu_items: [
        { id: 'i1', name_ar: 'شاي', name_en: 'Tea', price_egp: '25.00', is_available: true },
        { id: 'i2', name_ar: 'قهوة', name_en: 'Coffee', price_egp: '40', is_available: false }
      ]
    },
    { source_key: 'sold', name_ar: 'مخلص', name_en: 'Sold out', menu_items: [{ id: 'i3', name_ar: 'عصير', name_en: 'Juice', price_egp: '30', is_available: false }] },
    { source_key: 'empty', name_ar: 'فاضي', name_en: 'Empty', menu_items: null }
  ]);
  const shown = SkyownDb.availableSections(built);
  assert.equal(shown.length, 1);
  assert.equal(shown[0].key, 'hot-drink');
  same(shown[0].items.map((it) => it.id), ['i1']);
  assert.equal(built.length, 3, 'the input is not changed');
  same(SkyownDb.availableSections(null), []);
});

test('the config file holds a project URL and an anon key, and no secret key', () => {
  const cfg = fs.readFileSync(path.join(__dirname, '..', 'assets', 'supabase-config.js'), 'utf8');
  assert.ok(/url:\s*'https:\/\/[a-z0-9]+\.supabase\.co'/.test(cfg));
  assert.ok(/anonKey:\s*'(sb_publishable_[^']+|eyJ[^']+)'/.test(cfg));
  assert.ok(!/sb_secret_|service_role\s*['"]?\s*[:=]\s*['"][^'"]+/.test(cfg.replace(/NEVER put the service_role[^\n]*/g, '')));
});
