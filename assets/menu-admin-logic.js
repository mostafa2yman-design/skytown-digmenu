// SKYOWN menu editor helpers (no DOM, no network).
// Exposes window.SkyownMenuAdmin. Used by menu-admin.html (assets/menu-admin.js) and tests/.
// The server (server/db/007_menu_admin.sql) checks everything again. These checks only give
// the member a clear Arabic message before a request is sent.
(function (root) {
  'use strict';

  var NAME_MAX = 120;          // staff_add_menu_item: name and English name limit
  var DESC_MAX = 500;          // staff_add_menu_item: description limit
  var PRICE_LIMIT = 100000;    // the server refuses 100000 and above

  var PRICE_MESSAGES = {
    empty: 'اكتب السعر الأول.',
    format: 'السعر لازم يكون رقم بس، زي 45 أو 45.5.',
    negative: 'السعر مينفعش يكون بالسالب. لازم يكون صفر أو أكبر.',
    decimals: 'السعر ينفع فيه رقمين عشرة بالكتير، زي 45.75.',
    too_big: 'السعر كبير أوي. الحد الأقصى 99999.99.'
  };

  var CONFIGURE_ROLES = { owner: true, manager: true };
  var ROLE_LABELS = { owner: 'صاحب المطعم', manager: 'مدير', kitchen: 'المطبخ', floor: 'الصالة' };

  var SETUP_CODES = { '42703': true, '42883': true, 'PGRST202': true, 'PGRST204': true };
  var SETUP_TEXT = 'إدارة المنيو محتاجة تحديث في قاعدة البيانات. شغّل ملف 007 في Supabase الأول، وبعدين حدّث الصفحة.';

  function trim(s) {
    return String(s == null ? '' : s).replace(/^\s+|\s+$/g, '');
  }

  // Arabic-Indic and Persian digits become plain 0-9.
  function normDigits(s) {
    return String(s == null ? '' : s)
      .replace(/[٠-٩]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); })
      .replace(/[۰-۹]/g, function (d) { return String(d.charCodeAt(0) - 0x06F0); });
  }

  // For search: ignores case, Arabic short vowels, alef and ya/ta-marbuta spelling, extra spaces.
  function normalizeText(s) {
    return normDigits(s)
      .replace(/[ً-ٰٟـ]/g, '')
      .replace(/[أإآ]/g, 'ا')
      .replace(/ى/g, 'ي')
      .replace(/ة/g, 'ه')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .replace(/^ | $/g, '');
  }

  // Returns { ok: true, value } or { ok: false, reason }.
  // reason: empty | format | negative | decimals | too_big. Accepts "45", "45.5", "45,5", "٤٥٫٥".
  function parsePrice(raw) {
    var s = normDigits(trim(raw)).replace(/\s+/g, '').replace(/[٫،,]/g, '.');
    if (s === '') return { ok: false, reason: 'empty' };
    if (s.charAt(0) === '-' || s.charAt(0) === '+') {
      return { ok: false, reason: s.charAt(0) === '-' ? 'negative' : 'format' };
    }
    if (!/^(\d+|\d*\.\d+)$/.test(s)) return { ok: false, reason: 'format' };
    var dot = s.indexOf('.');
    if (dot >= 0 && s.length - dot - 1 > 2) return { ok: false, reason: 'decimals' };
    var value = Number(s);
    if (!isFinite(value) || value >= PRICE_LIMIT) return { ok: false, reason: 'too_big' };
    return { ok: true, value: Math.round(value * 100) / 100 };
  }

  function priceErrorText(reason) {
    return PRICE_MESSAGES[reason] || 'السعر مش مقبول. راجعه وجرب تاني.';
  }

  // Shows 45 as "45" and 45.5 as "45.5" (no trailing zeros), with the currency.
  function priceLabel(value) {
    var n = Number(value);
    if (!isFinite(n)) return '';
    return String(Math.round(n * 100) / 100) + ' ج.م';
  }

  // Plain number text for an input box.
  function priceInputValue(value) {
    if (value == null || value === '') return '';
    var n = Number(value);
    return isFinite(n) ? String(Math.round(n * 100) / 100) : '';
  }

  function isSamePrice(value, current) {
    return Math.round(Number(value) * 100) === Math.round(Number(current) * 100);
  }

  // Checks the add-item form. Returns { ok: true, args } (args named like the RPC parameters)
  // or { ok: false, field, message }.
  function checkNewItem(input) {
    var i = input || {};
    function fail(field, message) { return { ok: false, field: field, message: message }; }

    var categoryId = trim(i.category_id);
    if (!categoryId) return fail('category', 'اختار القسم الأول.');

    var nameAr = trim(i.name_ar).replace(/\s+/g, ' ');
    if (!nameAr) return fail('name', 'اكتب اسم الصنف.');
    if (nameAr.length > NAME_MAX) return fail('name', 'الاسم طويل. الحد 120 حرف.');

    var nameEn = trim(i.name_en).replace(/\s+/g, ' ');
    if (nameEn.length > NAME_MAX) return fail('name_en', 'الاسم بالإنجليزي طويل. الحد 120 حرف.');

    var desc = trim(i.description_ar);
    if (desc.length > DESC_MAX) return fail('description', 'الوصف طويل. الحد 500 حرف.');

    var price = parsePrice(i.price);
    if (!price.ok) return fail('price', priceErrorText(price.reason));

    return {
      ok: true,
      args: {
        p_category_id: categoryId,
        p_name_ar: nameAr,
        p_name_en: nameEn,
        p_price_egp: price.value,
        p_description_ar: desc || null
      }
    };
  }

  // Maps a request error to an Arabic message. Never shows raw server text.
  function errorText(err) {
    var status = err && err.status;
    var code = String((err && err.code) || '');
    if (status === 0 || code === 'network' || code === 'not_configured') {
      return 'مفيش اتصال بالإنترنت دلوقتي. جرب تاني.';
    }
    if (status === 401) return 'انتهت الجلسة. سجّل دخول تاني.';
    if (SETUP_CODES[code]) return SETUP_TEXT;
    if (code === '42501' || status === 403) {
      return 'الحساب ده مش مسموح له يعدّل المنيو. الصلاحية لصاحب المطعم أو المدير بس.';
    }
    if (code === 'P0002') return 'الصنف ده أو القسم مش موجود دلوقتي. حدّث الصفحة وجرب تاني.';
    if (code === 'P0001') return 'الصنف ده اتمسح قبل كده. حدّث الصفحة.';
    if (code === '22023' || code === '22003' || code === '22P02') {
      return 'البيانات دي مش مقبولة. راجع الاسم والسعر وجرب تاني.';
    }
    return 'حصلت مشكلة، جرب تاني.';
  }

  function byOrder(a, b) {
    var sa = Number(a.sort_order) || 0;
    var sb = Number(b.sort_order) || 0;
    if (sa !== sb) return sa - sb;
    return String(a.name_ar || '').localeCompare(String(b.name_ar || ''), 'ar');
  }

  function itemHaystack(item, catName) {
    return normalizeText([catName, item.name_ar, item.name_en, item.description_ar].join(' '));
  }

  // Builds the list for the screen: active categories in order, with their live items
  // (deleted items are left out). A search keeps only matching items; a category with no
  // match is left out. A category whose name matches shows all its items.
  // Returns [{ id, name_ar, name_en, total, unavailable, items, searching }].
  function buildSections(categories, query) {
    var tokens = normalizeText(query).split(' ').filter(function (t) { return t !== ''; });
    var out = [];
    (categories || []).slice().sort(byOrder).forEach(function (cat) {
      if (!cat || !cat.id || cat.is_active === false) return;
      var live = (cat.menu_items || []).filter(function (it) {
        return it && it.id && !it.deleted_at;
      }).slice().sort(byOrder);
      var catName = normalizeText(cat.name_ar + ' ' + (cat.name_en || ''));
      var items = live;
      if (tokens.length) {
        items = live.filter(function (it) {
          var hay = itemHaystack(it, catName);
          return tokens.every(function (t) { return hay.indexOf(t) >= 0; });
        });
        if (!items.length) return;
      }
      out.push({
        id: cat.id,
        name_ar: cat.name_ar || '',
        name_en: cat.name_en || '',
        total: live.length,
        unavailable: live.filter(function (it) { return it.is_available === false; }).length,
        items: items,
        searching: tokens.length > 0
      });
    });
    return out;
  }

  // Counts for the summary line: active categories, live items, unavailable items.
  function totals(categories) {
    var t = { categories: 0, items: 0, unavailable: 0 };
    (categories || []).forEach(function (cat) {
      if (!cat || cat.is_active === false) return;
      t.categories += 1;
      (cat.menu_items || []).forEach(function (it) {
        if (!it || it.deleted_at) return;
        t.items += 1;
        if (it.is_available === false) t.unavailable += 1;
      });
    });
    return t;
  }

  // Categories for the add-item dropdown (active ones only, in order).
  function activeCategories(categories) {
    return (categories || []).filter(function (c) {
      return c && c.id && c.is_active !== false;
    }).slice().sort(byOrder).map(function (c) {
      return { id: c.id, name_ar: c.name_ar || '' };
    });
  }

  // Finds an item in the loaded data. Returns { category, item } or null.
  function findItem(categories, itemId) {
    var list = categories || [];
    for (var c = 0; c < list.length; c++) {
      var items = list[c].menu_items || [];
      for (var i = 0; i < items.length; i++) {
        if (items[i] && items[i].id === itemId) return { category: list[c], item: items[i] };
      }
    }
    return null;
  }

  // Changes fields of one item in the loaded data. Returns true when it was found.
  function patchItem(categories, itemId, patch) {
    var found = findItem(categories, itemId);
    if (!found) return false;
    Object.keys(patch || {}).forEach(function (k) { found.item[k] = patch[k]; });
    return true;
  }

  // Takes an item out of the loaded data (after delete). Returns true when it was found.
  function removeItem(categories, itemId) {
    var found = findItem(categories, itemId);
    if (!found) return false;
    found.category.menu_items = found.category.menu_items.filter(function (it) { return it.id !== itemId; });
    return true;
  }

  // Adds a new item to a category in the loaded data. Returns true when the category exists.
  function addItem(categories, categoryId, item) {
    var list = categories || [];
    for (var c = 0; c < list.length; c++) {
      if (list[c].id === categoryId) {
        list[c].menu_items = (list[c].menu_items || []).concat([item]);
        return true;
      }
    }
    return false;
  }

  // Only the owner and the manager may change the menu (kitchen and floor only read it).
  function canConfigure(role) {
    return CONFIGURE_ROLES[role] === true;
  }

  function roleLabel(role) {
    return ROLE_LABELS[role] || 'موظف';
  }

  root.SkyownMenuAdmin = {
    canConfigure: canConfigure,
    roleLabel: roleLabel,
    parsePrice: parsePrice,
    priceErrorText: priceErrorText,
    priceLabel: priceLabel,
    priceInputValue: priceInputValue,
    isSamePrice: isSamePrice,
    checkNewItem: checkNewItem,
    errorText: errorText,
    normalizeText: normalizeText,
    buildSections: buildSections,
    totals: totals,
    activeCategories: activeCategories,
    findItem: findItem,
    patchItem: patchItem,
    removeItem: removeItem,
    addItem: addItem,
    SETUP_TEXT: SETUP_TEXT
  };
})(typeof window !== 'undefined' ? window : globalThis);
