// Unit tests for assets/staff-admin-logic.js and the staff screen page wiring.
// Run with: node --test tests/staff-admin-logic.test.js
// No network: the browser file is loaded in a vm sandbox.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const LOGIC = path.join(ROOT, 'assets', 'staff-admin-logic.js');
const PAGE = path.join(ROOT, 'staff-admin.html');

// Values made inside the vm sandbox have another prototype, so compare plain copies.
function plain(v) {
  return JSON.parse(JSON.stringify(v));
}

function load() {
  const sandbox = { window: {}, console };
  vm.runInNewContext(fs.readFileSync(LOGIC, 'utf8'), sandbox, { filename: LOGIC });
  return sandbox.window.SkyownStaffAdmin;
}

test('roles and labels', () => {
  const S = load();
  assert.deepEqual(plain(S.ROLES), ['owner', 'manager', 'kitchen', 'floor']);
  assert.equal(S.roleLabel('owner'), 'مالك');
  assert.equal(S.roleLabel('manager'), 'مدير');
  assert.equal(S.roleLabel('nope'), 'موظف');
  assert.equal(S.isRole('floor'), true);
  assert.equal(S.isRole('admin'), false);
  assert.equal(S.isOwner('owner'), true);
  assert.equal(S.isOwner('manager'), false);
  assert.ok(S.roleDescription('kitchen').length > 0);
});

test('email check trims, lower-cases and rejects bad input', () => {
  const S = load();
  assert.deepEqual(plain(S.checkEmail('  Ali@Example.COM ')), { ok: true, value: 'ali@example.com' });
  assert.equal(S.checkEmail('').ok, false);
  assert.equal(S.checkEmail('ali example@x.com').ok, false);
  assert.equal(S.checkEmail('ali@x').ok, false);
  assert.equal(S.checkEmail('ali@@x.com').ok, false);
  assert.equal(S.checkEmail('a'.repeat(250) + '@x.com').ok, false);
});

test('name check trims and limits to 60 characters', () => {
  const S = load();
  assert.deepEqual(plain(S.checkName('  أحمد  ')), { ok: true, value: 'أحمد' });
  assert.equal(S.checkName('   ').ok, false);
  assert.equal(S.checkName('ا'.repeat(60)).ok, true);
  assert.equal(S.checkName('ا'.repeat(61)).ok, false);
});

test('new staff form returns RPC arguments only when all three fields are valid', () => {
  const S = load();
  const good = S.checkNewStaff({ email: ' Sara@x.com ', name: ' سارة ', role: 'floor' });
  assert.equal(good.ok, true);
  assert.deepEqual(plain(good.args), { p_email: 'sara@x.com', p_name: 'سارة', p_role: 'floor' });
  const bad = S.checkNewStaff({ email: '', name: '', role: 'boss' });
  assert.equal(bad.ok, false);
  assert.equal(bad.args, null);
  assert.deepEqual(Object.keys(bad.errors).sort(), ['email', 'name', 'role']);
});

test('nobody can change their own role or switch off their own account', () => {
  const S = load();
  const me = { id: '1', role: 'owner', is_active: true, is_self: true };
  const other = { id: '2', role: 'manager', is_active: true, is_self: false };
  const off = { id: '3', role: 'floor', is_active: false, is_self: false };
  assert.equal(S.canChangeRole(me), false);
  assert.equal(S.canDeactivate(me), false);
  assert.equal(S.canChangeRole(other), true);
  assert.equal(S.canDeactivate(other), true);
  assert.equal(S.canDeactivate(off), false);
  assert.equal(S.canReactivate(off), true);
  assert.equal(S.canReactivate(other), false);
  assert.equal(S.statusLabel(off), 'موقوف');
  assert.equal(S.statusLabel(other), 'مفعّل');
});

test('list order puts owners first, then by name', () => {
  const S = load();
  const sorted = S.sortStaff([
    { display_name: 'ياسمين', role: 'floor' },
    { display_name: 'أحمد', role: 'manager' },
    { display_name: 'مصطفى', role: 'owner' }
  ]);
  assert.equal(sorted[0].role, 'owner');
  assert.deepEqual(sorted.slice(1).map(r => r.display_name), ['أحمد', 'ياسمين']);
});

test('error text maps server codes to clear Arabic messages', () => {
  const S = load();
  assert.equal(S.errorText({ status: 0 }), 'مفيش اتصال بالإنترنت دلوقتي. جرب تاني.');
  assert.equal(S.errorText({ status: 401 }), 'انتهت الجلسة. سجّل دخول تاني.');
  assert.equal(S.errorText({ status: 404, code: 'PGRST202' }), S.SETUP_TEXT);
  assert.equal(S.errorText({ status: 404, code: '42883' }), S.SETUP_TEXT);
  assert.match(S.SETUP_TEXT, /008/);
  assert.match(S.errorText({ status: 403, code: '42501' }), /للمالك بس/);
  assert.match(S.errorText({ code: 'SA001' }), /Authentication/);
  assert.match(S.errorText({ code: 'SA002' }), /مالك مفعّل/);
  assert.match(S.errorText({ code: 'SA003' }), /دورك/);
  assert.match(S.errorText({ code: 'SA004' }), /مربوط بمطعم تاني/);
  assert.match(S.errorText({ code: 'P0002' }), /مش موجود/);
  assert.match(S.errorText({ code: '22023' }), /مش مقبولة/);
  assert.equal(S.errorText({ code: 'XX999' }), 'حصلت مشكلة، جرب تاني.');
});

test('no English tool names or internal words leak into messages', () => {
  const S = load();
  const texts = [S.SETUP_TEXT, S.ADD_HOWTO, S.errorText({ code: 'SA001' }), S.errorText({ status: 0 })];
  texts.forEach(t => assert.doesNotMatch(t, /RPC|PGRST|SQLSTATE|supabase-|stack/i));
});

test('staff screen page loads the scripts it needs and has no inline handlers', () => {
  const html = fs.readFileSync(PAGE, 'utf8');
  assert.match(html, /assets\/supabase-client\.js/);
  assert.match(html, /assets\/staff-admin-logic\.js/);
  assert.match(html, /assets\/staff-admin\.js/);
  assert.match(html, /assets\/staff-admin\.css/);
  assert.match(html, /<body data-staff>/);
  assert.doesNotMatch(html, /\son(click|submit|change|input)\s*=/i);
});
