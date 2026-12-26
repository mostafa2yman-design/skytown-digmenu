// Unit tests for assets/guest-label.js. Run with: node --test tests/guest-label.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../assets/guest-label.js');

test('uses the name from the customer RPC (guest_name)', () => {
  assert.equal(G.guestLabel({ guest_name: 'ياسمين' }), 'ياسمين');
});

test('uses the name from the kitchen and waiter embed (guests object or array)', () => {
  assert.equal(G.guestLabel({ guests: { display_name: 'محمد' } }), 'محمد');
  assert.equal(G.guestLabel({ guests: [{ display_name: 'منى' }] }), 'منى');
});

test('uses the name stored in local mode (guest as text)', () => {
  assert.equal(G.guestLabel({ guest: 'عمر' }), 'عمر');
});

test('falls back to the friendly default when the name is missing or blank', () => {
  assert.equal(G.guestLabel({}), G.FALLBACK);
  assert.equal(G.guestLabel({ guests: null }), G.FALLBACK);
  assert.equal(G.guestLabel({ guests: [] }), G.FALLBACK);
  assert.equal(G.guestLabel({ guest_name: '   ' }), G.FALLBACK);
  assert.equal(G.guestLabel({ guest: '' }), G.FALLBACK);
  assert.equal(G.guestLabel(null), G.FALLBACK);
  assert.equal(G.guestLabel(undefined), G.FALLBACK);
});

test('trims spaces around the name', () => {
  assert.equal(G.guestLabel({ guest_name: '   أحمد   ' }), 'أحمد');
});

test('cuts long names to 60 characters and does not leave a trailing space', () => {
  const long = 'أ'.repeat(59) + ' ب ت';
  const out = G.guestLabel({ guest_name: long });
  assert.ok(out.length <= G.NAME_MAX);
  assert.equal(out, 'أ'.repeat(59));
});

test('keeps markup characters as plain text (the screen escapes them)', () => {
  assert.equal(G.guestLabel({ guest_name: '<b>x</b> & "y"' }), '<b>x</b> & "y"');
});

test('prefers guest_name over the other shapes', () => {
  assert.equal(G.guestLabel({ guest_name: 'A', guests: { display_name: 'B' }, guest: 'C' }), 'A');
});
