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

test('bar hint is hidden while the sent list is not known yet', () => {
  assert.deepEqual(L.hintState(0, null), { show: false, text: '' });
  assert.deepEqual(L.hintState(3, undefined), { show: false, text: '' });
});

test('bar hint says nothing reached the kitchen while the customer is still choosing', () => {
  assert.deepEqual(L.hintState(0, 0), { show: true, text: L.HINT_CHOOSING });
  assert.deepEqual(L.hintState(4, 0), { show: true, text: L.HINT_CHOOSING });
  assert.ok(L.HINT_CHOOSING.includes('لسه مفيش أي طلب وصل للمطبخ'));
});

test('bar hint never claims nothing was sent once an order was sent', () => {
  assert.deepEqual(L.hintState(0, 1), { show: true, text: L.HINT_SENT });
  assert.deepEqual(L.hintState(2, 1), { show: true, text: L.HINT_SENT_MORE });
  assert.ok(!L.HINT_SENT.includes('مفيش'), 'sent state must not say nothing was sent');
  assert.ok(!L.HINT_SENT_MORE.includes('مفيش'), 'sent state must not say nothing was sent');
});

test('bar hint text has no price, digits or currency', () => {
  [L.HINT_CHOOSING, L.HINT_SENT_MORE, L.HINT_SENT].forEach((text) => {
    assert.ok(!/\d/.test(text), 'no digits in: ' + text);
    assert.ok(!/ج\.م|جنيه|EGP/.test(text), 'no currency in: ' + text);
  });
});

test('note is trimmed and empty input gives an empty note', () => {
  assert.equal(L.normalizeNote('  من غير بصل  '), 'من غير بصل');
  assert.equal(L.normalizeNote('   '), '');
  assert.equal(L.normalizeNote(null), '');
  assert.equal(L.normalizeNote(undefined), '');
  assert.equal(L.normalizeNote(42), '42');
});

test('note keeps new lines but drops control characters', () => {
  assert.equal(L.normalizeNote('سطر1\nسطر2'), 'سطر1\nسطر2');
  assert.equal(L.normalizeNote('a\u0000b\u0007c'), 'abc');
});

test('note is cut to 200 characters and counted by character, not by byte', () => {
  assert.equal(L.NOTE_MAX, 200);
  const long = 'ب'.repeat(250);
  assert.equal(Array.from(L.normalizeNote(long)).length, 200);
  // an emoji is one character even though it takes two UTF-16 units
  const emoji = '😀'.repeat(205);
  assert.equal(Array.from(L.normalizeNote(emoji)).length, 200);
  assert.equal(L.noteRemaining('abc'), 197);
  assert.equal(L.noteRemaining(''), 200);
});

test('note cut does not leave a trailing space', () => {
  const text = 'a'.repeat(199) + ' bcd';
  assert.equal(L.normalizeNote(text), 'a'.repeat(199));
});

test('confirmation summary lists items as name and quantity, with the note', () => {
  const summary = L.buildConfirmSummary(
    [{ name: 'برجر', qty: 2, price: 85 }, { name: 'بيبسي', qty: 1, price: 15 }],
    '  من غير بصل  '
  );
  assert.deepEqual(summary.items, [{ name: 'برجر', qty: 2 }, { name: 'بيبسي', qty: 1 }]);
  assert.equal(summary.count, 3);
  assert.equal(summary.note, 'من غير بصل');
  assert.equal(summary.hasNote, true);
  assert.equal(summary.warm, L.CONFIRM_WARM);
});

test('confirmation summary without a note has no note and skips empty lines', () => {
  const summary = L.buildConfirmSummary([{ name: 'شاي', qty: 0 }, { name: '', qty: 2 }, { name: 'قهوة', qty: 1 }], '   ');
  assert.deepEqual(summary.items, [{ name: 'قهوة', qty: 1 }]);
  assert.equal(summary.hasNote, false);
  assert.equal(summary.note, '');
});

test('confirmation summary of an empty cart has no items', () => {
  const summary = L.buildConfirmSummary([], 'ملاحظة');
  assert.deepEqual(summary.items, []);
  assert.equal(summary.count, 0);
});

test('confirmation summary never holds a note longer than 200 characters', () => {
  const summary = L.buildConfirmSummary([{ name: 'شاي', qty: 1 }], 'x'.repeat(500));
  assert.equal(summary.note.length, 200);
});

test('confirm texts are the agreed Arabic wording', () => {
  assert.equal(L.CONFIRM_YES, 'أيوه، ابعت للمطبخ');
  assert.equal(L.CONFIRM_BACK, 'رجوع للتعديل');
  assert.equal(L.TOAST_SENT, 'تمام، طلبك وصل المطبخ ✅');
  assert.equal(L.NOTE_PLACEHOLDER, 'ملاحظة على الطلب (مثلاً: من غير بصل)');
});
