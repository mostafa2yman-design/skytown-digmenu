// SKYOWN table management helpers (no DOM, no network).
// Exposes window.SkyownTables. Used by manager-tables.html, table-qr-print.html and tests/.
// The QR code itself comes from assets/vendor/qrcode-generator.js (pinned, MIT licence).
(function (root) {
  'use strict';

  var TOKEN_BYTES = 16;                       // 16 random bytes = 32 hex characters
  var TOKEN_USABLE_RE = /^[A-Za-z0-9_-]{16,96}$/; // same range the customer page accepts
  var MAX_NUMBER_LENGTH = 16;                 // dining_tables.table_number is varchar(16)
  var CONFIGURE_ROLES = { owner: true, manager: true };
  var ROLE_LABELS = { owner: 'صاحب المطعم', manager: 'مدير', kitchen: 'المطبخ', floor: 'الصالة' };

  function trim(s) {
    return String(s == null ? '' : s).replace(/^\s+|\s+$/g, '');
  }

  // A random secret for the table's QR code. Uses the browser's secure random source only.
  function generateQrToken(cryptoObj) {
    var c = cryptoObj || root.crypto;
    if (!c || typeof c.getRandomValues !== 'function') {
      throw new Error('secure random source missing');
    }
    var bytes = new Uint8Array(TOKEN_BYTES);
    c.getRandomValues(bytes);
    var hex = '';
    for (var i = 0; i < bytes.length; i++) {
      hex += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
    }
    return hex;
  }

  function isUsableToken(token) {
    return typeof token === 'string' && TOKEN_USABLE_RE.test(token);
  }

  // Table numbers are English digits only (0-9), 1 to 16 of them.
  // Returns { ok: true, value } or { ok: false, reason } with reason empty | too_long | not_digits.
  function checkTableNumber(raw) {
    var v = trim(raw);
    if (!v) return { ok: false, reason: 'empty' };
    if (v.length > MAX_NUMBER_LENGTH) return { ok: false, reason: 'too_long' };
    if (!/^[0-9]+$/.test(v)) return { ok: false, reason: 'not_digits' };
    return { ok: true, value: v };
  }

  // Arabic text for a failed check from checkTableNumber.
  function numberProblemText(reason) {
    if (reason === 'too_long') return 'الرقم لازم يكون 16 رقم أو أقل.';
    if (reason === 'not_digits') return 'الرقم لازم يكون أرقام إنجليزي بس (من 0 لحد 9).';
    return 'اكتب رقم الطاولة الأول.';
  }

  // Confirmation text before a table is removed.
  function deleteConfirmText(number) {
    return 'هتمسح الطاولة ' + number + '؟ الكود بتاعها هيتقفل ومش هيشتغل تاني. ' +
      'لو الطاولة ليها حسابات قديمة، هتتشال من القايمة بس والحسابات القديمة هتفضل محفوظة.';
  }

  // Result text after a delete. mode comes from staff_delete_table: 'deleted' or 'hidden'.
  function deleteOutcomeText(mode, number) {
    if (mode === 'hidden') return 'الطاولة ' + number + ' اتشالت من القايمة. حساباتها القديمة لسه محفوظة.';
    return 'الطاولة ' + number + ' اتمسحت.';
  }

  // The customer link printed in the QR: <site folder>/index.html?qr=<token>.
  // The site folder is taken from the page address at runtime, never hardcoded.
  // Returns '' when the token is missing or not usable.
  function customerLink(pageHref, token) {
    if (!isUsableToken(token)) return '';
    var u = new URL('index.html', pageHref);
    u.search = '';
    u.hash = '';
    u.searchParams.set('qr', token);
    return u.href;
  }

  // Numeric-aware order: 2 before 10, and mixed labels still sort.
  function sortTables(list) {
    return (list || []).slice().sort(function (a, b) {
      return String(a.table_number).localeCompare(String(b.table_number), 'en', { numeric: true });
    });
  }

  // tables: dining_tables rows (id, table_number, is_active, qr_token).
  // openSessions: table_sessions rows that are still open (table_id, opened_at).
  function buildTableViews(tables, openSessions, pageHref) {
    var openBy = {};
    (openSessions || []).forEach(function (s) {
      if (s && s.table_id && !s.closed_at) openBy[s.table_id] = s;
    });
    return sortTables(tables).map(function (t) {
      var session = openBy[t.id] || null;
      var active = t.is_active !== false;
      var link = customerLink(pageHref, t.qr_token);
      return {
        id: t.id,
        number: String(t.table_number),
        isActive: active,
        statusLabel: active ? 'مفتوحة للزباين' : 'مقفولة (متوقفة)',
        statusClass: active ? 'live' : 'done',
        hasSession: !!session,
        sessionOpenedAt: session ? session.opened_at : null,
        sessionLabel: session ? 'فيه جلسة مفتوحة' : 'مفيش جلسة مفتوحة',
        link: link,
        qrReady: !!link
      };
    });
  }

  // Only active tables with a working link get a printed card.
  function printableTables(views) {
    return (views || []).filter(function (v) { return v.isActive && v.qrReady; });
  }

  function canConfigure(role) {
    return CONFIGURE_ROLES[role] === true;
  }

  function roleLabel(role) {
    return ROLE_LABELS[role] || '';
  }

  // Tells whether a new table number clashes with an existing one (case and spacing ignored).
  function isDuplicateNumber(views, number) {
    var wanted = trim(number).replace(/\s+/g, ' ').toLowerCase();
    return (views || []).some(function (v) {
      return trim(v.number).replace(/\s+/g, ' ').toLowerCase() === wanted;
    });
  }

  // Arabic message for an error from supabase-client.js. Never includes raw server text.
  // action: 'signin' | 'load' | 'add' | 'toggle'
  function errorText(err, action) {
    var status = err && err.status;
    var code = (err && err.code) || '';
    if (status === 0 || code === 'network' || code === 'not_configured') {
      return 'مفيش اتصال بالإنترنت دلوقتي. جرب تاني.';
    }
    if (status === 401) return 'انتهت الجلسة. سجّل دخول تاني.';
    if (action === 'signin' && (status === 400 || status === 422)) return 'الإيميل أو الباسورد غلط.';
    if (code === '42501' || status === 403) {
      return 'الحساب ده مش مسموح له يعدّل الطاولات. الصلاحية لصاحب المطعم أو المدير بس.';
    }
    if (code === '23505') return 'رقم الطاولة ده موجود قبل كده. اختار رقم تاني.';
    if (code === '23514' || code === '22023') {
      return 'الرقم لازم يكون أرقام إنجليزي بس (من 0 لحد 9)، من 1 لحد 16 رقم.';
    }
    if (code === '22001') return 'الرقم طويل أوي. الرقم لازم يكون 16 رقم أو أقل.';
    if (code === '55000') return 'فيه جلسة مفتوحة على الطاولة دي دلوقتي. اقفلها الأول وبعدين امسحها.';
    if (code === 'P0002') return 'الطاولة دي مش موجودة دلوقتي. حدّث الصفحة وجرب تاني.';
    return 'حصلت مشكلة، جرب تاني.';
  }

  // Builds the QR as SVG markup (vector, so it prints sharp). text must be the customer link.
  function qrSvg(text, altText, lib) {
    var make = lib || root.qrcode;
    if (typeof make !== 'function') throw new Error('qr library missing');
    var qr = make(0, 'M');
    qr.addData(String(text));
    qr.make();
    return qr.createSvgTag({ cellSize: 4, margin: 4, scalable: true, alt: altText || 'QR code' });
  }

  root.SkyownTables = {
    generateQrToken: generateQrToken,
    isUsableToken: isUsableToken,
    checkTableNumber: checkTableNumber,
    numberProblemText: numberProblemText,
    deleteConfirmText: deleteConfirmText,
    deleteOutcomeText: deleteOutcomeText,
    customerLink: customerLink,
    sortTables: sortTables,
    buildTableViews: buildTableViews,
    printableTables: printableTables,
    canConfigure: canConfigure,
    roleLabel: roleLabel,
    isDuplicateNumber: isDuplicateNumber,
    errorText: errorText,
    qrSvg: qrSvg
  };
})(typeof window !== 'undefined' ? window : globalThis);
