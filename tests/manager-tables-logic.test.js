// Unit tests for assets/manager-tables-logic.js, the vendored QR library and staffPost in
// assets/supabase-client.js. Run with: node --test tests/
// No network: the browser files are loaded in a vm sandbox, with fetch and localStorage mocked.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const LOGIC = path.join(ROOT, 'assets', 'manager-tables-logic.js');
const QR_LIB = path.join(ROOT, 'assets', 'vendor', 'qrcode-generator.js');
const CLIENT = path.join(ROOT, 'assets', 'supabase-client.js');
const PAGES = ['manager-tables.html', 'table-qr-print.html'].map((f) => path.join(ROOT, f));

const PAGE_HREF = 'https://example.github.io/skytown-digmenu/manager-tables.html?x=1#top';
const TOKEN = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';

function same(actual, expected) {
  assert.deepStrictEqual(JSON.parse(JSON.stringify(actual)), expected);
}

function loadLogic(extra) {
  const sandbox = Object.assign({
    URL,
    crypto: webcrypto,
    console
  }, extra || {});
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(LOGIC, 'utf8'), sandbox, { filename: 'manager-tables-logic.js' });
  return sandbox;
}

const T = loadLogic().SkyownTables;

// ---------- token ----------

test('generateQrToken makes 32 lowercase hex characters', () => {
  for (let i = 0; i < 200; i++) {
    const t = T.generateQrToken();
    assert.match(t, /^[0-9a-f]{32}$/);
    assert.equal(T.isUsableToken(t), true);
  }
});

test('generateQrToken gives different values each time', () => {
  const seen = new Set();
  for (let i = 0; i < 1000; i++) seen.add(T.generateQrToken());
  assert.equal(seen.size, 1000);
});

test('generateQrToken uses getRandomValues with 16 bytes', () => {
  const calls = [];
  const fake = {
    getRandomValues(arr) {
      calls.push(arr.length);
      for (let i = 0; i < arr.length; i++) arr[i] = 0x0f;
      return arr;
    }
  };
  assert.equal(T.generateQrToken(fake), '0f'.repeat(16));
  same(calls, [16]);
});

test('generateQrToken refuses to run without a secure random source', () => {
  assert.throws(() => T.generateQrToken({}), /secure random source missing/);
  assert.throws(() => T.generateQrToken({ getRandomValues: 5 }), /secure random source missing/);
});

test('isUsableToken accepts only tokens in the range the customer page accepts', () => {
  assert.equal(T.isUsableToken(TOKEN), true);
  assert.equal(T.isUsableToken('short'), false);
  assert.equal(T.isUsableToken(''), false);
  assert.equal(T.isUsableToken(null), false);
  assert.equal(T.isUsableToken('has space in it 1234567890'), false);
});

// ---------- table number ----------

test('checkTableNumber keeps English digits only, trimmed', () => {
  same(T.checkTableNumber('  12  '), { ok: true, value: '12' });
  same(T.checkTableNumber('007'), { ok: true, value: '007' });
  same(T.checkTableNumber('1234567890123456'), { ok: true, value: '1234567890123456' });
});

test('checkTableNumber reports empty, too long and anything that is not a digit', () => {
  same(T.checkTableNumber(''), { ok: false, reason: 'empty' });
  same(T.checkTableNumber('   '), { ok: false, reason: 'empty' });
  same(T.checkTableNumber('12345678901234567'), { ok: false, reason: 'too_long' });
  same(T.checkTableNumber('VIP'), { ok: false, reason: 'not_digits' });
  same(T.checkTableNumber('A1'), { ok: false, reason: 'not_digits' });
  same(T.checkTableNumber('٣'), { ok: false, reason: 'not_digits' });
  same(T.checkTableNumber('١٢'), { ok: false, reason: 'not_digits' });
  same(T.checkTableNumber('1 2'), { ok: false, reason: 'not_digits' });
  same(T.checkTableNumber('5<b>'), { ok: false, reason: 'not_digits' });
  same(T.checkTableNumber('1.5'), { ok: false, reason: 'not_digits' });
  same(T.checkTableNumber('-3'), { ok: false, reason: 'not_digits' });
});

test('numberProblemText explains each refusal in Arabic', () => {
  assert.match(T.numberProblemText('not_digits'), /أرقام إنجليزي بس/);
  assert.match(T.numberProblemText('too_long'), /16 رقم/);
  assert.equal(T.numberProblemText('empty'), 'اكتب رقم الطاولة الأول.');
});

test('deleteConfirmText and deleteOutcomeText say what happens, without raw text', () => {
  assert.match(T.deleteConfirmText('7'), /هتمسح الطاولة 7؟/);
  assert.match(T.deleteConfirmText('7'), /الحسابات القديمة هتفضل محفوظة/);
  assert.equal(T.deleteOutcomeText('deleted', '7'), 'الطاولة 7 اتمسحت.');
  assert.match(T.deleteOutcomeText('hidden', '7'), /اتشالت من القايمة/);
  assert.match(T.deleteOutcomeText('hidden', '7'), /محفوظة/);
});

test('isDuplicateNumber ignores case and extra spaces', () => {
  const views = [{ number: 'A1' }, { number: '12' }];
  assert.equal(T.isDuplicateNumber(views, ' a1 '), true);
  assert.equal(T.isDuplicateNumber(views, '1 2'), false);
  assert.equal(T.isDuplicateNumber(views, '12'), true);
  assert.equal(T.isDuplicateNumber([], '12'), false);
});

// ---------- customer link ----------

test('customerLink points to index.html next to the page, with the token as qr', () => {
  assert.equal(
    T.customerLink(PAGE_HREF, TOKEN),
    'https://example.github.io/skytown-digmenu/index.html?qr=' + TOKEN
  );
});

test('customerLink works from a site root and a nested folder, with no hardcoded host', () => {
  assert.equal(T.customerLink('https://mysite.test/manager-tables.html', TOKEN), 'https://mysite.test/index.html?qr=' + TOKEN);
  assert.equal(T.customerLink('http://localhost:8080/a/b/table-qr-print.html', TOKEN), 'http://localhost:8080/a/b/index.html?qr=' + TOKEN);
});

test('customerLink returns an empty string when the token is missing or unusable', () => {
  assert.equal(T.customerLink(PAGE_HREF, ''), '');
  assert.equal(T.customerLink(PAGE_HREF, undefined), '');
  assert.equal(T.customerLink(PAGE_HREF, 'bad token!'), '');
});

// ---------- order and views ----------

test('sortTables sorts numbers in natural order', () => {
  const rows = [{ table_number: '10' }, { table_number: '2' }, { table_number: '1A' }];
  same(T.sortTables(rows).map((r) => r.table_number), ['1A', '2', '10']);
  // the input list is not changed
  same(rows.map((r) => r.table_number), ['10', '2', '1A']);
});

test('buildTableViews shows status, open session and link for each table', () => {
  const tables = [
    { id: 't2', table_number: '2', is_active: true, qr_token: TOKEN },
    { id: 't1', table_number: '1', is_active: false, qr_token: TOKEN },
    { id: 't3', table_number: '3', is_active: true, qr_token: null }
  ];
  const sessions = [
    { table_id: 't2', opened_at: '2026-12-25T10:00:00Z', closed_at: null },
    { table_id: 't3', opened_at: '2026-12-25T09:00:00Z', closed_at: '2026-12-25T09:30:00Z' }
  ];
  const views = T.buildTableViews(tables, sessions, PAGE_HREF);
  same(views.map((v) => v.number), ['1', '2', '3']);

  same(views[0], {
    id: 't1', number: '1', isActive: false, statusLabel: 'مقفولة (متوقفة)', statusClass: 'done',
    hasSession: false, sessionOpenedAt: null, sessionLabel: 'مفيش جلسة مفتوحة',
    link: 'https://example.github.io/skytown-digmenu/index.html?qr=' + TOKEN, qrReady: true
  });
  assert.equal(views[1].hasSession, true);
  assert.equal(views[1].sessionOpenedAt, '2026-12-25T10:00:00Z');
  assert.equal(views[1].statusClass, 'live');
  assert.equal(views[2].hasSession, false, 'a closed session does not count as open');
  assert.equal(views[2].qrReady, false);
  assert.equal(views[2].link, '');
});

test('printableTables keeps only active tables that have a working link', () => {
  const tables = [
    { id: 'a', table_number: '1', is_active: true, qr_token: TOKEN },
    { id: 'b', table_number: '2', is_active: false, qr_token: TOKEN },
    { id: 'c', table_number: '3', is_active: true, qr_token: null }
  ];
  const printable = T.printableTables(T.buildTableViews(tables, [], PAGE_HREF));
  same(printable.map((v) => v.id), ['a']);
});

// ---------- roles and errors ----------

test('canConfigure is true only for owner and manager', () => {
  assert.equal(T.canConfigure('owner'), true);
  assert.equal(T.canConfigure('manager'), true);
  assert.equal(T.canConfigure('kitchen'), false);
  assert.equal(T.canConfigure('floor'), false);
  assert.equal(T.canConfigure(undefined), false);
  assert.equal(T.canConfigure('Owner'), false);
  assert.equal(T.canConfigure('constructor'), false);
});

test('errorText gives plain Arabic and never raw server text', () => {
  const raw = 'SECRET server detail sb_secret_xyz';
  assert.equal(T.errorText({ status: 0 }, 'load'), 'مفيش اتصال بالإنترنت دلوقتي. جرب تاني.');
  assert.equal(T.errorText({ status: 401 }, 'toggle'), 'انتهت الجلسة. سجّل دخول تاني.');
  assert.match(T.errorText({ status: 403, reason: raw }, 'add'), /صاحب المطعم أو المدير/);
  assert.match(T.errorText({ code: '42501' }, 'add'), /صاحب المطعم أو المدير/);
  assert.match(T.errorText({ code: '23505' }, 'add'), /موجود قبل كده/);
  assert.match(T.errorText({ code: '23514' }, 'add'), /أرقام إنجليزي بس/);
  assert.match(T.errorText({ code: '22023' }, 'rename'), /أرقام إنجليزي بس/);
  assert.match(T.errorText({ code: '22001' }, 'add'), /16 رقم/);
  assert.match(T.errorText({ code: '55000' }, 'delete'), /جلسة مفتوحة/);
  assert.match(T.errorText({ code: 'P0002' }, 'delete'), /مش موجودة/);
  assert.equal(T.errorText({ status: 400 }, 'signin'), 'الإيميل أو الباسورد غلط.');
  assert.equal(T.errorText({ status: 400 }, 'toggle'), 'حصلت مشكلة، جرب تاني.');
  assert.equal(T.errorText({ code: 'not_configured' }, 'load'), 'مفيش اتصال بالإنترنت دلوقتي. جرب تاني.');
  for (const err of [{ status: 500, reason: raw }, { status: 418, message: raw }, {}]) {
    for (const action of ['signin', 'load', 'add', 'toggle']) {
      assert.equal(T.errorText(err, action).includes('SECRET'), false);
      assert.equal(T.errorText(err, action).includes('sb_secret'), false);
    }
  }
});

test('roleLabel gives Arabic names and empty for unknown roles', () => {
  assert.equal(T.roleLabel('owner'), 'صاحب المطعم');
  assert.equal(T.roleLabel('kitchen'), 'المطبخ');
  assert.equal(T.roleLabel('nope'), '');
});

// ---------- QR code (vendored library) ----------

test('qrSvg builds an SVG QR for the customer link using the vendored library', () => {
  const sandbox = loadLogic();
  vm.runInContext(fs.readFileSync(QR_LIB, 'utf8'), sandbox, { filename: 'qrcode-generator.js' });
  assert.equal(typeof sandbox.qrcode, 'function');

  const link = T.customerLink(PAGE_HREF, TOKEN);
  const L = sandbox.SkyownTables;
  const svg = L.qrSvg(link, 'QR code');
  assert.match(svg, /^<svg[\s>]/);
  assert.match(svg, /<\/svg>$/);
  assert.match(svg, /<description id="qrcode-description">QR code<\/description>/);
  // Same input gives the same picture, different link gives a different picture.
  assert.equal(L.qrSvg(link, 'QR code'), svg);
  assert.notEqual(L.qrSvg(T.customerLink(PAGE_HREF, '0'.repeat(32)), 'QR code'), svg);
});

test('qrSvg throws when the library is missing', () => {
  const sandbox = loadLogic();
  assert.throws(() => sandbox.SkyownTables.qrSvg('https://x.test/index.html?qr=' + TOKEN), /qr library missing/);
});

test('the vendored library file is the pinned copy (licence header kept)', () => {
  const src = fs.readFileSync(QR_LIB, 'utf8');
  assert.match(src, /Copyright \(c\) 2009 Kazuhiko Arase/);
  assert.match(src, /Licensed under the MIT license/);
  const hash = require('node:crypto').createHash('sha256').update(fs.readFileSync(QR_LIB)).digest('hex');
  assert.equal(hash, '79ec86f82856005b1c887905cfccfcfbec3821ca61c7fd5a952faa5f778f791c');
});

// ---------- pages ----------

test('the new pages load nothing from another host (no runtime CDN)', () => {
  for (const file of PAGES) {
    const html = fs.readFileSync(file, 'utf8');
    assert.equal(/(src|href)=["']https?:\/\//i.test(html), false, path.basename(file) + ' loads an external file');
    assert.equal(/<script[^>]+src=["'](?!assets\/|data\/)/i.test(html), false, path.basename(file) + ' has a script outside assets/');
  }
});

test('the print page is marked and the table screen has the sign-in and table root', () => {
  const print = fs.readFileSync(PAGES[1], 'utf8');
  assert.match(print, /<body data-page="print">/);
  const screen = fs.readFileSync(PAGES[0], 'utf8');
  assert.match(screen, /<div id="root"><\/div>/);
  assert.match(screen, /assets\/manager-tables\.js/);
});

// ---------- staffPost in supabase-client.js ----------

const URL_OK = 'https://abcdefgh.supabase.co';
const SESSION_KEY = 'skyown-staff-session-v1';

function makeClientSandbox() {
  const store = new Map();
  const calls = [];
  const sandbox = {
    SKYOWN_SUPABASE: { url: URL_OK, anonKey: 'sb_publishable_test_key' },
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
  store.set(SESSION_KEY, JSON.stringify({
    access_token: 'staff-access', refresh_token: 'r', expires_at: Date.now() + 3600000, user_id: 'user-1'
  }));
  return sandbox;
}

function mockFetch(sandbox, status, body) {
  sandbox.fetch = (url, init) => {
    sandbox.calls.push({ url, init });
    const text = body === undefined ? '' : JSON.stringify(body);
    return Promise.resolve({ ok: status >= 200 && status < 300, status, text: () => Promise.resolve(text) });
  };
}

test('staffPost sends a signed-in POST with return=representation and returns the new row', async () => {
  const sb = makeClientSandbox();
  mockFetch(sb, 201, [{ id: 'new-id', table_number: '12' }]);
  const row = await sb.SkyownDb.staffPost('dining_tables', { restaurant_id: 'r1', table_number: '12', qr_token: TOKEN });
  same(row, { id: 'new-id', table_number: '12' });
  assert.equal(sb.calls.length, 1);
  const c = sb.calls[0];
  assert.equal(c.url, URL_OK + '/rest/v1/dining_tables');
  assert.equal(c.init.method, 'POST');
  assert.equal(c.init.headers.Authorization, 'Bearer staff-access');
  assert.equal(c.init.headers.Prefer, 'return=representation');
  same(JSON.parse(c.init.body), { restaurant_id: 'r1', table_number: '12', qr_token: TOKEN });
});

test('staffPost rejects with 403 when the server returns no row', async () => {
  const sb = makeClientSandbox();
  mockFetch(sb, 201, []);
  const err = await sb.SkyownDb.staffPost('dining_tables', { table_number: '1' }).then(() => null, (e) => e);
  assert.equal(err.status, 403);
});

test('staffPost passes the server error status and code through', async () => {
  const sb = makeClientSandbox();
  mockFetch(sb, 403, { code: '42501', message: 'new row violates row-level security policy' });
  const err = await sb.SkyownDb.staffPost('dining_tables', { table_number: '1' }).then(() => null, (e) => e);
  assert.equal(err.status, 403);
  assert.equal(err.code, '42501');
  assert.equal(T.errorText(err, 'add'), 'الحساب ده مش مسموح له يعدّل الطاولات. الصلاحية لصاحب المطعم أو المدير بس.');
});

test('staffPost is exported on SkyownDb', () => {
  const sb = makeClientSandbox();
  assert.equal(typeof sb.SkyownDb.staffPost, 'function');
  assert.equal(typeof sb.SkyownDb.staffPatch, 'function');
});
