// Unit tests for assets/reports-logic.js (day boundaries, totals, grouping, details).
// Run: node --test tests/reports-logic.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../assets/reports-logic.js');
const G = require('../assets/guest-label.js');

test('Cairo midnight is +02:00 in winter and +03:00 in summer (DST)', () => {
  // 2026-12-25 00:00 Cairo (winter, UTC+2) is 2026-12-24T22:00Z.
  assert.equal(R.cairoWallToMs(2026, 12, 25, 0, 0), Date.UTC(2026, 11, 24, 22, 0));
  // 2026-07-01 00:00 Cairo (summer, UTC+3) is 2026-06-30T21:00Z.
  assert.equal(R.cairoWallToMs(2026, 7, 1, 0, 0), Date.UTC(2026, 5, 30, 21, 0));
});

test('day range is the Cairo calendar day, not the UTC day', () => {
  // 00:30 Cairo on 25 Dec = 22:30Z on 24 Dec. UTC still says 24 Dec.
  const now = Date.UTC(2026, 11, 24, 22, 30);
  const r = R.cairoDayRange(now);
  assert.equal(r.key, '2026-12-25');
  assert.equal(r.startMs, Date.UTC(2026, 11, 24, 22, 0));
  assert.equal(r.endMs, Date.UTC(2026, 11, 25, 22, 0));
});

test('day range end is exactly 24 hours later in winter and 23 hours on the spring-forward day', () => {
  const winter = R.cairoDayRange(Date.UTC(2026, 11, 25, 8, 0));
  assert.equal(winter.endMs - winter.startMs, 24 * 3600 * 1000);
  // Egypt DST started Friday 2026-04-24 (clocks jump 00:00 -> 01:00), so that day is 23 hours long.
  const spring = R.cairoDayRange(Date.UTC(2026, 3, 24, 12, 0));
  assert.equal(spring.key, '2026-04-24');
  assert.equal(spring.endMs - spring.startMs, 23 * 3600 * 1000);
});

test('cairoDayKey follows Cairo time around midnight', () => {
  assert.equal(R.cairoDayKey(Date.UTC(2026, 11, 24, 21, 59)), '2026-12-24');
  assert.equal(R.cairoDayKey(Date.UTC(2026, 11, 24, 22, 0)), '2026-12-25');
});

test('dayLabelAr returns an Arabic date text', () => {
  const label = R.dayLabelAr(Date.UTC(2026, 11, 25, 10, 0));
  assert.match(label, /ديسمبر/);
  assert.match(label, /٢٠٢٦|2026/);
});

test('toCents and formatMoney handle integers, decimals and strings', () => {
  assert.equal(R.toCents('45.50'), 4550);
  assert.equal(R.toCents(120), 12000);
  assert.equal(R.toCents(null), 0);
  assert.equal(R.formatMoney(0), '0 ج.م');
  assert.equal(R.formatMoney(12000), '120 ج.م');
  assert.equal(R.formatMoney(4550), '45.50 ج.م');
  assert.equal(R.formatMoney(125005), '1,250.05 ج.م');
  assert.equal(R.formatMoney(-500), '-5 ج.م');
});

test('order and session totals use price x quantity and skip cancelled items and orders', () => {
  const orders = [
    { id: 'a', status: 'served', order_items: [
      { unit_price_egp: '50', quantity: 2, status: 'served' },
      { unit_price_egp: '30', quantity: 1, status: 'cancelled' }
    ] },
    { id: 'b', status: 'cancelled', order_items: [{ unit_price_egp: '999', quantity: 1, status: 'new' }] },
    { id: 'c', status: 'new', order_items: [
      { unit_price_egp: '12.25', quantity: 4, status: 'new' }
    ] },
    { id: 'd', status: 'new', order_items: [{ unit_price_egp: '70', quantity: 1, status: 'cancelled' }] }
  ];
  assert.equal(R.orderTotalCents(orders[0]), 10000);
  assert.equal(R.orderTotalCents(orders[1]), 0);
  assert.equal(R.isCancelledOrder(orders[3]), true);
  assert.equal(R.sessionTotalCents(orders), 10000 + 4900);
});

test('summarizeClosed counts only sessions closed on the given Cairo day', () => {
  const now = Date.UTC(2026, 11, 25, 12, 0); // 14:00 Cairo, 25 Dec
  const r = R.cairoDayRange(now);
  const rows = [
    // Closed yesterday 23:30 Cairo: excluded.
    { session_id: 's1', table_id: 't1', table_number: '1', closed_at: '2026-12-24T21:30:00Z', total_egp: '300' },
    // Opened yesterday, closed today 00:10 Cairo: included (closed today).
    { session_id: 's2', table_id: 't2', table_number: '2', closed_at: '2026-12-24T22:10:00Z', total_egp: '150.50' },
    // Closed today at 13:00 UTC: included.
    { session_id: 's3', table_id: 't3', table_number: '3', closed_at: '2026-12-25T13:00:00Z', total_egp: 200 },
    // Closed 00:05 Cairo on 26 Dec: excluded.
    { session_id: 's4', table_id: 't4', table_number: '4', closed_at: '2026-12-25T22:05:00Z', total_egp: 80 },
    // Still open: no closed_at, excluded.
    { session_id: 's5', table_id: 't5', table_number: '5', closed_at: null, total_egp: 40 }
  ];
  const sum = R.summarizeClosed(rows, r.startMs, r.endMs);
  assert.equal(sum.count, 2);
  assert.equal(sum.totalCents, 15050 + 20000);
  assert.deepEqual(sum.tables.map(t => t.tableNumber), ['2', '3']);
  assert.equal(R.formatMoney(sum.totalCents), '350.50 ج.م');
});

test('summarizeClosed with no rows gives zero', () => {
  const sum = R.summarizeClosed([], 0, 1);
  assert.deepEqual(sum, { count: 0, totalCents: 0, tables: [] });
});

test('buildSessionDetails marks cancelled orders and leaves them out of the total', () => {
  const session = { id: 's1', table_number: '7', opened_at: '2026-12-25T10:00:00Z' };
  const orders = [
    { id: 'o2', status: 'new', placed_at: '2026-12-25T10:20:00Z', guest_note: 'بدون بصل',
      guests: { display_name: 'منى' },
      order_items: [{ item_name_ar: 'كشري', unit_price_egp: '45', quantity: 2, status: 'new', kitchen_note: '' }] },
    { id: 'o1', status: 'cancelled', placed_at: '2026-12-25T10:05:00Z',
      guests: [{ display_name: '<b>أحمد</b>' }],
      order_items: [{ item_name_ar: 'عصير', unit_price_egp: '20', quantity: 1, status: 'cancelled' }] },
    { id: 'o3', status: 'served', placed_at: '2026-12-25T10:30:00Z', guests: [{ display_name: 'طلب الويتر' }],
      order_items: [{ item_name_ar: 'شاي', unit_price_egp: '10', quantity: 3, status: 'served' }] }
  ];
  const d = R.buildSessionDetails(session, orders, G.guestLabel);
  assert.equal(d.tableNumber, '7');
  assert.equal(d.orders.length, 3);
  // Sorted by placed time.
  assert.deepEqual(d.orders.map(o => o.id), ['o1', 'o2', 'o3']);
  assert.equal(d.orders[0].cancelled, true);
  assert.equal(d.orders[0].totalCents, 0);
  assert.equal(d.orders[0].guestName, '<b>أحمد</b>', 'name is plain text; the screen must escape it');
  assert.equal(d.orders[1].guestName, 'منى');
  assert.equal(d.orders[1].note, 'بدون بصل');
  assert.equal(d.orders[1].items[0].lineCents, 9000);
  assert.equal(d.orders[2].guestName, 'طلب الويتر');
  assert.equal(d.totalCents, 9000 + 3000);
  assert.equal(d.activeOrderCount, 2);
});

test('buildSessionDetails falls back to the default guest name and tolerates a missing label function', () => {
  const orders = [{ id: 'x', status: 'new', order_items: [{ unit_price_egp: 5, quantity: 1, status: 'new' }] }];
  const d = R.buildSessionDetails({ id: 's' }, orders, G.guestLabel);
  assert.equal(d.orders[0].guestName, 'ضيف');
  const d2 = R.buildSessionDetails({ id: 's' }, orders, null);
  assert.equal(d2.orders[0].guestName, 'ضيف');
});

test('groupBySession groups rows per session in input order', () => {
  const m = R.groupBySession([{ session_id: 'a', id: 1 }, { session_id: 'b', id: 2 }, { session_id: 'a', id: 3 }]);
  assert.deepEqual(Object.keys(m).sort(), ['a', 'b']);
  assert.deepEqual(m.a.map(r => r.id), [1, 3]);
});

test('openTableSummary reads count and running total from the overview row', () => {
  assert.deepEqual(R.openTableSummary({ order_count: 3, total_egp: '145.00' }), { orderCount: 3, totalCents: 14500 });
  assert.deepEqual(R.openTableSummary(null), { orderCount: 0, totalCents: 0 });
});
