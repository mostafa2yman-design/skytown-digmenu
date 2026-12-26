// Pure helpers for the waiter screen (assets/waiter.js): cart, search, totals and Arabic error text.
// No DOM and no network. Browser: window.SkyownWaiterLogic. Node tests: require() this file.
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SkyownWaiterLogic = api;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  var MAX_QTY = 20;
  var NOTE_MAX = 300;
  var WAITER_ROLES = ['owner', 'manager', 'floor'];
  var ROLE_LABELS = { owner: 'صاحب المطعم', manager: 'مدير', kitchen: 'المطبخ', floor: 'الصالة' };

  function trimStr(s) {
    return String(s == null ? '' : s).replace(/^\s+|\s+$/g, '');
  }

  function copyLine(line, quantity) {
    return {
      menu_item_id: line.menu_item_id,
      name_ar: line.name_ar,
      name_en: line.name_en || '',
      price: line.price,
      quantity: quantity === undefined ? line.quantity : quantity,
      kitchen_note: line.kitchen_note || ''
    };
  }

  // Adds delta (+1 or -1) for one menu item. Quantity stays within 0..20; 0 removes the line.
  // Returns a new cart and never changes the one passed in.
  function changeQty(cart, item, delta) {
    var out = [];
    var found = false;
    for (var i = 0; i < cart.length; i++) {
      var line = cart[i];
      if (line.menu_item_id === item.id) {
        found = true;
        var q = Math.min(MAX_QTY, Math.max(0, line.quantity + delta));
        if (q > 0) out.push(copyLine(line, q));
      } else {
        out.push(copyLine(line));
      }
    }
    if (!found && delta > 0) {
      out.push({
        menu_item_id: item.id,
        name_ar: item.name_ar,
        name_en: item.name_en || '',
        price: Number(item.price) || 0,
        quantity: Math.min(MAX_QTY, delta),
        kitchen_note: ''
      });
    }
    return out;
  }

  function setLineNote(cart, menuItemId, note) {
    return cart.map(function (line) {
      var copy = copyLine(line);
      if (line.menu_item_id === menuItemId) copy.kitchen_note = trimStr(note).slice(0, NOTE_MAX);
      return copy;
    });
  }

  function quantityOf(cart, menuItemId) {
    for (var i = 0; i < cart.length; i++) {
      if (cart[i].menu_item_id === menuItemId) return cart[i].quantity;
    }
    return 0;
  }

  function cartCount(cart) {
    return cart.reduce(function (sum, line) { return sum + line.quantity; }, 0);
  }

  function cartTotal(cart) {
    var sum = cart.reduce(function (acc, line) { return acc + line.price * line.quantity; }, 0);
    return Math.round(sum * 100) / 100;
  }

  // Lines for the database call. Prices are never sent: the server reads them from the menu.
  function toRpcItems(cart) {
    var lines = [];
    for (var i = 0; i < cart.length; i++) {
      var line = cart[i];
      var q = Number(line.quantity);
      if (Math.floor(q) !== q || q < 1 || q > MAX_QTY) {
        var bad = new Error('invalid quantity');
        bad.code = '22023';
        throw bad;
      }
      var out = { menu_item_id: line.menu_item_id, quantity: q };
      var note = trimStr(line.kitchen_note);
      if (note) out.kitchen_note = note.slice(0, NOTE_MAX);
      lines.push(out);
    }
    if (!lines.length) {
      var empty = new Error('empty cart');
      empty.code = '22023';
      throw empty;
    }
    return lines;
  }

  // Arabic search: ignores diacritics, unifies alef, ya and ta marbuta, and letter case.
  function normalizeText(s) {
    return String(s == null ? '' : s)
      .replace(/[ؐ-ًؚ-ٰٟ]/g, '')
      .replace(/[آأإ]/g, 'ا')
      .replace(/ى/g, 'ي')
      .replace(/ة/g, 'ه')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .replace(/^ | $/g, '');
  }

  // sections: the shape from SkyownDb.buildMenuSections. Returns a flat list of items.
  function filterItems(sections, query, categoryKey) {
    var q = normalizeText(query);
    var out = [];
    (sections || []).forEach(function (section) {
      if (categoryKey && categoryKey !== 'all' && section.key !== categoryKey) return;
      (section.items || []).forEach(function (item) {
        var hay = normalizeText(item.name_ar) + ' ' + normalizeText(item.name_en);
        if (q && hay.indexOf(q) === -1) return;
        out.push({
          id: item.id,
          name_ar: item.name_ar,
          name_en: item.name_en,
          price: item.price,
          subheading: item.subheading || '',
          description_ar: item.description_ar || '',
          available: item.available === true,
          category_key: section.key,
          category_name: section.name_ar
        });
      });
    });
    return out;
  }

  function money(n) {
    return String(Math.round(Number(n || 0) * 100) / 100);
  }

  function canWait(role) {
    return WAITER_ROLES.indexOf(role) !== -1;
  }

  // Maps a failed request to a short Arabic sentence. Raw server text is never shown.
  function friendlyError(err) {
    var status = err && err.status;
    var code = err && err.code;
    var reason = String((err && err.reason) || (err && err.message) || '');
    if (status === 401) return 'انتهت الجلسة. سجّل دخول تاني.';
    if (status === 0) return 'مفيش اتصال بالإنترنت دلوقتي. جرب تاني.';
    if (code === 'P0001') {
      if (reason.indexOf('busy') !== -1) return 'كل الطاولات مشغولة دلوقتي.';
      if (reason.indexOf('not available') !== -1) return 'صنف من الطلب مش متاح دلوقتي. شيله وجرب تاني.';
      return 'الطلب مينفعش دلوقتي.';
    }
    if (code === 'P0002') return 'الحساب ده اتقفل قبل كده أو الطاولة مش متاحة. حدّث الشاشة.';
    if (code === '42501' || status === 403) return 'الحساب ده مش مسموح له بالعملية دي. كلّم صاحب المطعم.';
    if (code === '22023' || code === '22001') return 'بيانات الطلب مش مظبوطة. راجع الكميات والملاحظات.';
    return 'حصلت مشكلة، جرب تاني.';
  }

  return {
    MAX_QTY: MAX_QTY,
    NOTE_MAX: NOTE_MAX,
    ROLE_LABELS: ROLE_LABELS,
    trimStr: trimStr,
    changeQty: changeQty,
    setLineNote: setLineNote,
    quantityOf: quantityOf,
    cartCount: cartCount,
    cartTotal: cartTotal,
    toRpcItems: toRpcItems,
    normalizeText: normalizeText,
    filterItems: filterItems,
    money: money,
    canWait: canWait,
    friendlyError: friendlyError
  };
}));
