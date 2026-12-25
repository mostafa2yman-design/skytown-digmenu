'use strict';

// Unit tests for assets/cart-logic.js (pure cart arithmetic, no DOM).
// Run: node --test tests/cart-logic.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../assets/cart-logic.js');

test('line total multiplies quantity by price', () => {
  assert.equal(L.lineTotal(3, 12.5), 37.5);
  assert.equal(L.lineTotal(1, 85), 85);
});

test('line total ignores fractional or bad quantities and prices', () => {
  assert.equal(L.lineTotal(2.7, 10), 20);
  assert.equal(L.lineTotal(-1, 10), 0);
  assert.equal(L.lineTotal('x', 10), 0);
  assert.equal(L.lineTotal(2, 'abc'), 0);
  assert.equal(L.lineTotal(2, undefined), 0);
});

test('cart totals sum the count and the money', () => {
  assert.deepEqual(L.totals([{ qty: 2, price: 12.5 }, { qty: 1, price: 30 }]), { count: 3, total: 55 });
  assert.deepEqual(L.totals([]), { count: 0, total: 0 });
  assert.deepEqual(L.totals(undefined), { count: 0, total: 0 });
});

test('cart totals avoid floating point drift', () => {
  assert.equal(L.totals([{ qty: 3, price: 0.1 }]).total, 0.3);
  assert.equal(L.totals([{ qty: 1, price: 0.1 }, { qty: 1, price: 0.2 }]).total, 0.3);
});

test('sent total leaves out cancelled orders', () => {
  const orders = [
    { status: 'new', total: 100 },
    { status: 'cancelled', total: 50 },
    { status: 'closed', total: 25.5 }
  ];
  assert.equal(L.sentTotal(orders), 125.5);
  assert.equal(L.sentTotal([]), 0);
  assert.equal(L.sentTotal(null), 0);
});

test('grand total is the cart plus the sent orders', () => {
  assert.equal(L.grandTotal(55, 125.5), 180.5);
  assert.equal(L.grandTotal(0, 0), 0);
  assert.equal(L.grandTotal(0.1, 0.2), 0.3);
});

test('stepping a quantity up and down', () => {
  assert.deepEqual(L.stepQty(5, 1, null), { qty: 6, remove: false, capped: false });
  assert.deepEqual(L.stepQty(5, -2, null), { qty: 3, remove: false, capped: false });
});

test('stepping below one asks for removal', () => {
  assert.deepEqual(L.stepQty(1, -1, null), { qty: 0, remove: true, capped: false });
  assert.deepEqual(L.stepQty(2, -5, null), { qty: 0, remove: true, capped: false });
});

test('stepping above the cap is refused and keeps the quantity', () => {
  assert.deepEqual(L.stepQty(20, 1, 20), { qty: 20, remove: false, capped: true });
  assert.deepEqual(L.stepQty(19, 1, 20), { qty: 20, remove: false, capped: false });
  assert.deepEqual(L.stepQty(19, 5, 20), { qty: 19, remove: false, capped: true });
});

test('formatEgp prints plain numbers without drift', () => {
  assert.equal(L.formatEgp(12.5), '12.5');
  assert.equal(L.formatEgp(0.1 + 0.2), '0.3');
  assert.equal(L.formatEgp(180), '180');
});

test('collapsed button shows the item count and never a price', () => {
  const state = L.buttonState({ count: 3, total: 55 }, 125.5);
  assert.equal(state.count, 3);
  assert.equal(state.text, 'عدد الأصناف في السلة');
  assert.ok(!/\d/.test(state.text), 'label must not contain digits or money');
  assert.ok(!/ج\.م/.test(state.text), 'label must not contain the currency');
});

test('collapsed button with an empty cart shows no count and no price, even with sent orders', () => {
  assert.deepEqual(L.buttonState({ count: 0, total: 0 }, 0), { count: 0, text: 'السلة فاضية' });
  assert.deepEqual(L.buttonState({ count: 0, total: 0 }, 180), { count: 0, text: 'طلباتك في الجلسة' });
  assert.deepEqual(L.buttonState(undefined, undefined), { count: 0, text: 'السلة فاضية' });
});
