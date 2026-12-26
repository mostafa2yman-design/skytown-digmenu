// Pure helper for showing which guest placed an order (kitchen, waiter, customer screens).
// No DOM and no network. Browser: window.SkyownGuestLabel. Node tests: require() this file.
// The helper returns plain text only. Screens must still escape it before putting it in HTML.
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SkyownGuestLabel = api;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  var FALLBACK = 'ضيف';
  var NAME_MAX = 60;

  function trimStr(s) {
    return String(s == null ? '' : s).replace(/^\s+|\s+$/g, '');
  }

  // Finds the name in any of the shapes the screens hold:
  // guest_name (customer RPC), guests.display_name (kitchen and waiter embed, object or array),
  // or guest (local mode, plain text).
  function rawName(order) {
    if (!order || typeof order !== 'object') return '';
    if (typeof order.guest_name === 'string') return order.guest_name;
    if (typeof order.guest === 'string') return order.guest;
    var g = Array.isArray(order.guests) ? order.guests[0] : order.guests;
    if (g && typeof g.display_name === 'string') return g.display_name;
    return '';
  }

  // Name to show next to an order. Trimmed, cut to a sane length, and a friendly default when empty.
  function guestLabel(order) {
    var name = trimStr(rawName(order)).slice(0, NAME_MAX).replace(/\s+$/, '');
    return name || FALLBACK;
  }

  return { guestLabel: guestLabel, FALLBACK: FALLBACK, NAME_MAX: NAME_MAX };
}));
