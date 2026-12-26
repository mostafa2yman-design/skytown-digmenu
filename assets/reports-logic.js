// Pure helpers for the manager tables screen: day boundaries, bill totals, grouping and money text.
// No DOM and no network. Browser: window.SkyownReports. Node tests: require() this file.
// Money is handled in piastres (cents, integers) to avoid decimal rounding errors.
// The restaurant has no timezone setting, so "today" is the Africa/Cairo calendar day.
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SkyownReports = api;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  var TZ = 'Africa/Cairo';
  var CURRENCY = 'ج.م';
  var partsFormat = null;

  function getPartsFormat() {
    if (!partsFormat) {
      partsFormat = new Intl.DateTimeFormat('en-US', {
        timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit'
      });
    }
    return partsFormat;
  }

  // Wall-clock parts of a real instant, in Cairo time.
  function cairoParts(ms) {
    var out = {};
    getPartsFormat().formatToParts(new Date(ms)).forEach(function (p) { out[p.type] = p.value; });
    return {
      year: Number(out.year), month: Number(out.month), day: Number(out.day),
      hour: Number(out.hour), minute: Number(out.minute), second: Number(out.second)
    };
  }

  // Offset of Cairo wall time from UTC at a given instant, in ms (for example +3h in summer).
  function offsetAt(ms) {
    var p = cairoParts(ms);
    var wallAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    return wallAsUtc - Math.floor(ms / 1000) * 1000;
  }

  // Real UTC instant for a Cairo wall-clock time. Checks the offset again so DST days stay right.
  function cairoWallToMs(year, month, day, hour, minute) {
    var guess = Date.UTC(year, month - 1, day, hour || 0, minute || 0, 0);
    var off1 = offsetAt(guess);
    var t = guess - off1;
    var off2 = offsetAt(t);
    if (off2 !== off1) t = guess - off2;
    return t;
  }

  // Day key 'YYYY-MM-DD' of the Cairo calendar day that contains the instant.
  function cairoDayKey(ms) {
    var p = cairoParts(ms);
    return p.year + '-' + pad2(p.month) + '-' + pad2(p.day);
  }

  function pad2(n) { return n < 10 ? '0' + n : String(n); }

  // [startMs, endMs) of the Cairo calendar day that contains nowMs.
  function cairoDayRange(nowMs) {
    var p = cairoParts(nowMs);
    var start = cairoWallToMs(p.year, p.month, p.day, 0, 0);
    var end = cairoWallToMs(p.year, p.month, p.day + 1, 0, 0);
    return { startMs: start, endMs: end, key: cairoDayKey(nowMs) };
  }

  // Arabic date text for the card title, e.g. "الجمعة ٢٥ ديسمبر ٢٠٢٦" (ar-EG), Cairo calendar.
  function dayLabelAr(nowMs) {
    try {
      return new Intl.DateTimeFormat('ar-EG', {
        timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
      }).format(new Date(nowMs));
    } catch (e) {
      return cairoDayKey(nowMs);
    }
  }

  // Piastres from a price or a sum. Accepts numbers and numeric strings from the database.
  function toCents(value) {
    var n = Number(value);
    if (!isFinite(n)) return 0;
    return Math.round(n * 100);
  }

  // "N ج.م" for whole pounds, two decimals when there are piastres.
  function formatMoney(cents) {
    var c = Math.round(Number(cents) || 0);
    var sign = c < 0 ? '-' : '';
    c = Math.abs(c);
    var whole = Math.floor(c / 100);
    var frac = c % 100;
    var wholeText = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return sign + wholeText + (frac ? '.' + pad2(frac) : '') + ' ' + CURRENCY;
  }

  function isCancelledItem(item) {
    return !!item && item.status === 'cancelled';
  }

  // An order counts as cancelled when its status says so, or when every item in it is cancelled.
  function isCancelledOrder(order) {
    if (!order) return false;
    if (order.status === 'cancelled') return true;
    var items = Array.isArray(order.order_items) ? order.order_items : [];
    return items.length > 0 && items.every(isCancelledItem);
  }

  function itemLineCents(item) {
    var qty = Math.max(0, Math.round(Number(item.quantity) || 0));
    return toCents(item.unit_price_egp) * qty;
  }

  // Bill of one order in piastres. Cancelled items and cancelled orders count as zero.
  function orderTotalCents(order) {
    if (isCancelledOrder(order)) return 0;
    var items = Array.isArray(order.order_items) ? order.order_items : [];
    return items.reduce(function (sum, item) {
      return isCancelledItem(item) ? sum : sum + itemLineCents(item);
    }, 0);
  }

  // Bill of a session: sum of its non-cancelled orders.
  function sessionTotalCents(orders) {
    return (orders || []).reduce(function (sum, o) { return sum + orderTotalCents(o); }, 0);
  }

  // Groups rows by session id, keeping the input order inside each group.
  function groupBySession(rows) {
    var map = {};
    (rows || []).forEach(function (row) {
      var key = String(row.session_id);
      if (!map[key]) map[key] = [];
      map[key].push(row);
    });
    return map;
  }

  // Sessions closed inside [startMs, endMs). Rows come from table_session_overview.
  // Uses closed_at, so a table opened yesterday and closed today counts for today.
  function summarizeClosed(sessions, startMs, endMs) {
    var list = (sessions || []).filter(function (s) {
      if (!s || !s.closed_at) return false;
      var t = Date.parse(s.closed_at);
      return isFinite(t) && t >= startMs && t < endMs;
    }).map(function (s) {
      return {
        sessionId: String(s.session_id || s.id || ''),
        tableId: String(s.table_id || ''),
        tableNumber: String(s.table_number == null ? '' : s.table_number),
        closedAt: s.closed_at,
        closedMs: Date.parse(s.closed_at),
        totalCents: toCents(s.total_egp)
      };
    });
    list.sort(function (a, b) { return a.closedMs - b.closedMs; });
    var totalCents = list.reduce(function (sum, s) { return sum + s.totalCents; }, 0);
    return { count: list.length, totalCents: totalCents, tables: list };
  }

  // Details for the open-table sheet, built from one session and its orders (all statuses).
  // guestLabel: function(order) -> name text (assets/guest-label.js). Cancelled orders are marked, not counted.
  function buildSessionDetails(session, orders, guestLabel) {
    var label = typeof guestLabel === 'function' ? guestLabel : function () { return 'ضيف'; };
    var list = (orders || []).map(function (o) {
      var cancelled = isCancelledOrder(o);
      var items = (Array.isArray(o.order_items) ? o.order_items : []).map(function (it) {
        var qty = Math.max(0, Math.round(Number(it.quantity) || 0));
        var unit = toCents(it.unit_price_egp);
        return {
          name: String(it.item_name_ar || it.item_name_en || ''),
          quantity: qty,
          unitCents: unit,
          lineCents: cancelled || isCancelledItem(it) ? 0 : unit * qty,
          cancelled: cancelled || isCancelledItem(it),
          note: String(it.kitchen_note || '')
        };
      });
      return {
        id: String(o.id || ''),
        guestName: label(o),
        status: cancelled ? 'cancelled' : String(o.status || ''),
        cancelled: cancelled,
        placedAt: o.placed_at || '',
        note: String(o.guest_note || ''),
        items: items,
        totalCents: orderTotalCents(o)
      };
    });
    list.sort(function (a, b) { return String(a.placedAt).localeCompare(String(b.placedAt)); });
    return {
      sessionId: session ? String(session.id || session.session_id || '') : '',
      tableNumber: session && session.table_number != null ? String(session.table_number) : '',
      openedAt: session ? (session.opened_at || '') : '',
      orders: list,
      activeOrderCount: list.filter(function (o) { return !o.cancelled; }).length,
      totalCents: sessionTotalCents(orders)
    };
  }

  // Running total and active order count for an open table from the overview row.
  function openTableSummary(overview) {
    if (!overview) return { orderCount: 0, totalCents: 0 };
    return {
      orderCount: Math.max(0, Math.round(Number(overview.order_count) || 0)),
      totalCents: toCents(overview.total_egp)
    };
  }

  return {
    TZ: TZ,
    CURRENCY: CURRENCY,
    cairoParts: cairoParts,
    cairoWallToMs: cairoWallToMs,
    cairoDayKey: cairoDayKey,
    cairoDayRange: cairoDayRange,
    dayLabelAr: dayLabelAr,
    toCents: toCents,
    formatMoney: formatMoney,
    isCancelledOrder: isCancelledOrder,
    orderTotalCents: orderTotalCents,
    sessionTotalCents: sessionTotalCents,
    groupBySession: groupBySession,
    summarizeClosed: summarizeClosed,
    buildSessionDetails: buildSessionDetails,
    openTableSummary: openTableSummary
  };
}));
