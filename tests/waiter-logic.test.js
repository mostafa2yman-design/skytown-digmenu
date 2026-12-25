// Unit tests for assets/waiter-logic.js. Run with: node --test tests/waiter-logic.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../assets/waiter-logic.js');

const A = { id: '11111111-1111-4111-8111-111111111111', name_ar: 'قهوة تركي', name_en: 'Turkish coffee', price: 35 };
const B = { id: '22222222-2222-4222-8222-222222222222', name_ar: 'عصير برتقال', name_en: 'Orange juice', price: 60.5 };

test('changeQty adds a line, increments, decrements and removes at zero', () => {
  let cart = L.changeQty([], A, 1);
  assert.equal(L.quantityOf(cart, A.id), 1);
  cart = L.changeQty(cart, A, 1);
  assert.equal(L.quantityOf(cart, A.id), 2);
  cart = L.changeQty(cart, A, -1);
  assert.equal(L.quantityOf(cart, A.id), 1);
  cart = L.changeQty(cart, A, -1);
  assert.equal(cart.length, 0);
});

test('changeQty never goes below 0 or above 20', () => {
  let cart = L.changeQty([], A, -1);
  assert.equal(cart.length, 0);
  for (let i = 0; i < 30; i++) cart = L.changeQty(cart, A, 1);
  assert.equal(L.quantityOf(cart, A.id), 20);
});

test('changeQty returns a new cart and leaves the old one unchanged', () => {
  const before = L.changeQty([], A, 1);
  const after = L.changeQty(before, B, 1);
  assert.equal(before.length, 1);
  assert.equal(after.length, 2);
});

test('cartCount and cartTotal add up quantities times price', () => {
  let cart = L.changeQty([], A, 2);
  cart = L.changeQty(cart, B, 1);
  assert.equal(L.cartCount(cart), 3);
  assert.equal(L.cartTotal(cart), 130.5);
});

test('setLineNote trims the note and cuts it to 300 characters', () => {
  const cart = L.setLineNote(L.changeQty([], A, 1), A.id, '   بدون سكر   ');
  assert.equal(cart[0].kitchen_note, 'بدون سكر');
  const long = L.setLineNote(cart, A.id, 'x'.repeat(400));
  assert.equal(long[0].kitchen_note.length, 300);
});

test('toRpcItems sends only ids, quantities and notes, never a price', () => {
  let cart = L.changeQty([], A, 2);
  cart = L.setLineNote(cart, A.id, 'سادة');
  const lines = L.toRpcItems(cart);
  assert.deepEqual(JSON.parse(JSON.stringify(lines)), [{ menu_item_id: A.id, quantity: 2, kitchen_note: 'سادة' }]);
  assert.equal('price' in lines[0], false);
  assert.equal('unit_price_egp' in lines[0], false);
});

test('toRpcItems refuses an empty cart and bad quantities with code 22023', () => {
  assert.throws(() => L.toRpcItems([]), (e) => e.code === '22023');
  const bad = [{ menu_item_id: A.id, quantity: 21, price: 1 }];
  assert.throws(() => L.toRpcItems(bad), (e) => e.code === '22023');
  const half = [{ menu_item_id: A.id, quantity: 2.5, price: 1 }];
  assert.throws(() => L.toRpcItems(half), (e) => e.code === '22023');
});

test('normalizeText ignores diacritics, alef forms and letter case', () => {
  assert.equal(L.normalizeText('  قَهْوَة   إسبريسو '), 'قهوه اسبريسو');
  assert.equal(L.normalizeText('ORANGE juice'), 'orange juice');
});

const SECTIONS = [
  { key: 'bar', name_ar: 'مشروبات', items: [
    { id: A.id, name_ar: 'قهوة تركي', name_en: 'Turkish coffee', price: 35, available: true },
    { id: B.id, name_ar: 'عصير برتقال', name_en: 'Orange juice', price: 60.5, available: false }
  ] },
  { key: 'kitchen', name_ar: 'أكل', items: [
    { id: 'c', name_ar: 'فطار إفرنجي', name_en: 'Western breakfast', price: 120, available: true }
  ] }
];

test('filterItems searches Arabic and English names and filters by category', () => {
  assert.equal(L.filterItems(SECTIONS, '', 'all').length, 3);
  assert.deepEqual(L.filterItems(SECTIONS, 'قهوه', 'all').map((i) => i.id), [A.id]);
  assert.deepEqual(L.filterItems(SECTIONS, 'JUICE', 'all').map((i) => i.id), [B.id]);
  assert.deepEqual(L.filterItems(SECTIONS, '', 'kitchen').map((i) => i.id), ['c']);
  assert.equal(L.filterItems(SECTIONS, 'فطار', 'bar').length, 0);
});

test('filterItems keeps availability so the picker can grey items out', () => {
  const items = L.filterItems(SECTIONS, '', 'bar');
  assert.equal(items.find((i) => i.id === B.id).available, false);
});

test('money prints two decimals at most and canWait allows only floor, manager and owner', () => {
  assert.equal(L.money(60.5), '60.5');
  assert.equal(L.money(10.123), '10.12');
  assert.equal(L.canWait('floor'), true);
  assert.equal(L.canWait('manager'), true);
  assert.equal(L.canWait('owner'), true);
  assert.equal(L.canWait('kitchen'), false);
});

test('friendlyError gives Arabic text for each known failure and never raw text', () => {
  const busy = L.friendlyError({ status: 400, code: 'P0001', reason: 'All tables are busy right now' });
  assert.equal(busy, 'كل الطاولات مشغولة دلوقتي.');
  const item = L.friendlyError({ status: 400, code: 'P0001', reason: 'An item is not available right now' });
  assert.match(item, /مش متاح/);
  assert.match(L.friendlyError({ status: 400, code: 'P0002', reason: 'This table has no open session' }), /اتقفل/);
  assert.match(L.friendlyError({ status: 403, code: '42501', reason: 'Waiter access is required' }), /مش مسموح/);
  assert.match(L.friendlyError({ status: 400, code: '22001', reason: 'note too long' }), /مش مظبوطة/);
  assert.match(L.friendlyError({ status: 401 }), /سجّل دخول/);
  assert.match(L.friendlyError({ status: 0 }), /اتصال/);
  const other = L.friendlyError({ status: 500, code: 'XX000', reason: 'secret internal detail' });
  assert.equal(other, 'حصلت مشكلة، جرب تاني.');
  assert.equal(other.indexOf('secret'), -1);
});
