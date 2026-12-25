// SKYOWN cart arithmetic (no DOM). Used by assets/cart-ui.js and tests/cart-logic.test.js.
// Client-side totals are for display only: the server prices the order it receives.
(function (root) {
  'use strict';

  function num(v) {
    var n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  function toCents(price) {
    return Math.round(num(price) * 100);
  }

  function lineTotal(qty, price) {
    return toCents(price) * Math.floor(num(qty)) / 100;
  }

  // lines: [{qty, price}] -> {count, total}
  function totals(lines) {
    var count = 0, cents = 0;
    (lines || []).forEach(function (line) {
      var qty = Math.floor(num(line.qty));
      count += qty;
      cents += toCents(line.price) * qty;
    });
    return { count: count, total: cents / 100 };
  }

  // orders: [{status, total}]. Cancelled orders are not part of the bill.
  function sentTotal(orders) {
    var cents = 0;
    (orders || []).forEach(function (order) {
      if (order && order.status !== 'cancelled') cents += toCents(order.total);
    });
    return cents / 100;
  }

  function grandTotal(cartTotal, sent) {
    return (toCents(cartTotal) + toCents(sent)) / 100;
  }

  // Moves a line quantity by delta. Going below 1 means the line is removed; going above max is refused.
  function stepQty(qty, delta, max) {
    var current = Math.floor(num(qty));
    var next = current + Math.floor(Number(delta) || 0);
    var cap = max == null ? Infinity : max;
    if (next < 1) return { qty: 0, remove: true, capped: false };
    if (next > cap) return { qty: current, remove: false, capped: true };
    return { qty: next, remove: false, capped: false };
  }

  function formatEgp(n) {
    return String(toCents(n) / 100);
  }

  // What the collapsed floating button shows: a count and a short label, never a price.
  // totals: {count} from totals(); sent: number (money of orders already sent in the session).
  function buttonState(totals, sent) {
    var count = totals && totals.count ? totals.count : 0;
    if (count) return { count: count, text: 'عدد الأصناف في السلة' };
    if (num(sent)) return { count: 0, text: 'طلباتك في الجلسة' };
    return { count: 0, text: 'السلة فاضية' };
  }

  var api = {
    lineTotal: lineTotal,
    totals: totals,
    sentTotal: sentTotal,
    grandTotal: grandTotal,
    stepQty: stepQty,
    formatEgp: formatEgp,
    buttonState: buttonState
  };

  root.SkyownCartLogic = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
