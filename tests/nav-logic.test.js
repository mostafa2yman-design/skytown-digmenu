// Unit tests for assets/nav-logic.js. Run with: node --test tests/nav-logic.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const N = require('../assets/nav-logic.js');

const STAFF = { staffPage: true, fromManager: false };
const CUSTOMER = { staffPage: false, fromManager: false };
const FROM_MANAGER = { staffPage: false, fromManager: true };

test('signed out or role unknown shows no button anywhere', () => {
  assert.equal(N.navAction({ ...STAFF, signedIn: false, role: null }), 'none');
  assert.equal(N.navAction({ ...STAFF, signedIn: true, role: null }), 'none');
  assert.equal(N.navAction({ ...STAFF, signedIn: false, role: 'owner' }), 'none');
  assert.equal(N.navAction({ ...FROM_MANAGER, signedIn: false, role: 'manager' }), 'none');
  assert.equal(N.navAction({ ...FROM_MANAGER, signedIn: true, role: null }), 'none');
});

test('owner and manager get the back-to-management button on staff screens', () => {
  assert.equal(N.navAction({ ...STAFF, signedIn: true, role: 'owner' }), 'manager');
  assert.equal(N.navAction({ ...STAFF, signedIn: true, role: 'manager' }), 'manager');
});

test('floor, kitchen and any other role get sign out on staff screens, never the management link', () => {
  assert.equal(N.navAction({ ...STAFF, signedIn: true, role: 'floor' }), 'signout');
  assert.equal(N.navAction({ ...STAFF, signedIn: true, role: 'kitchen' }), 'signout');
  assert.equal(N.navAction({ ...STAFF, signedIn: true, role: 'cashier' }), 'signout');
});

test('customer menu never shows the management button without ?from=manager', () => {
  for (const role of ['owner', 'manager', 'floor', 'kitchen']) {
    assert.equal(N.navAction({ ...CUSTOMER, signedIn: true, role }), 'none', role);
  }
  assert.equal(N.navAction({ ...CUSTOMER, signedIn: false, role: null }), 'none');
});

test('customer menu with ?from=manager: only owner or manager sees the back button', () => {
  assert.equal(N.navAction({ ...FROM_MANAGER, signedIn: true, role: 'owner' }), 'manager');
  assert.equal(N.navAction({ ...FROM_MANAGER, signedIn: true, role: 'manager' }), 'manager');
  assert.equal(N.navAction({ ...FROM_MANAGER, signedIn: true, role: 'floor' }), 'none');
  assert.equal(N.navAction({ ...FROM_MANAGER, signedIn: true, role: 'kitchen' }), 'none');
  assert.equal(N.navAction({ ...FROM_MANAGER, signedIn: false, role: 'owner' }), 'none');
});

test('missing input does not throw and shows nothing', () => {
  assert.equal(N.navAction(), 'none');
  assert.equal(N.navAction({}), 'none');
});

test('buttonFor gives the Arabic label and link or action', () => {
  assert.deepEqual(N.buttonFor('manager'), { kind: 'manager', label: 'رجوع للإدارة', href: 'manager.html' });
  assert.deepEqual(N.buttonFor('signout'), { kind: 'signout', label: 'تسجيل خروج', act: 'logout' });
  assert.equal(N.buttonFor('none'), null);
  assert.equal(N.buttonFor(undefined), null);
});

test('no button ever links to manager.html except the manager kind', () => {
  for (const action of ['signout', 'none']) {
    const b = N.buttonFor(action);
    assert.ok(!b || !b.href, action);
  }
});

test('isManagerRole only accepts owner and manager', () => {
  assert.equal(N.isManagerRole('owner'), true);
  assert.equal(N.isManagerRole('manager'), true);
  assert.equal(N.isManagerRole('floor'), false);
  assert.equal(N.isManagerRole('kitchen'), false);
  assert.equal(N.isManagerRole(null), false);
});
