// SKYOWN table management (manager-tables.html) and the printable QR sheet (table-qr-print.html).
// Uses the same staff sign-in and session as the kitchen screen (assets/supabase-client.js).
// Needs assets/supabase-client.js, assets/manager-tables-logic.js and assets/vendor/qrcode-generator.js.
(function () {
  'use strict';

  var SD = window.SkyownDb;
  var T = window.SkyownTables;
  var root = document.getElementById('root');
  if (!SD || !T || !root) return;

  var isPrint = (document.body && document.body.getAttribute('data-page')) === 'print';
  var TABLES_PATH = '/rest/v1/dining_tables?select=id,table_number,is_active,qr_token&order=table_number.asc';
  var SESSIONS_PATH = '/rest/v1/table_sessions?select=id,table_id,opened_at,closed_at&closed_at=is.null';
  var ME_PATH = '/rest/v1/staff_members?select=display_name,role,restaurant_id&is_active=eq.true&auth_user_id=eq.';

  var staff = null;   // { display_name, role, restaurant_id }
  var views = [];     // table views from SkyownTables.buildTableViews
  var busy = false;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function trim(s) { return String(s || '').replace(/^\s+|\s+$/g, ''); }
  function timeOf(iso) {
    try { return new Date(iso).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; }
  }
  function notice(text) {
    var el = document.getElementById('notice');
    if (!el) return;
    el.textContent = text || '';
    el.hidden = !text;
  }
  function frame(inner) {
    root.innerHTML = '<main class="app"><header class="top"><img src="assets/brand.png" alt="SKYOWN">' +
      '<div><b>SKYOWN</b><small>إدارة الطاولات</small></div></header>' + inner + '</main>';
  }
  function findView(id) {
    for (var i = 0; i < views.length; i++) { if (views[i].id === id) return views[i]; }
    return null;
  }

  function setupScreen(msg) {
    frame('<section class="welcome"><h1>الربط بقاعدة البيانات مش جاهز</h1>' +
      '<p>' + esc(msg) + '</p>' +
      '<p>لازم الإعدادات تتملّى الأول. كلّم اللي جهز الموقع.</p></section>');
  }

  // ---------- sign in (same flow as kitchen.html) ----------

  function loadStaff() {
    var s = SD.loadSession();
    if (!s || !s.user_id) {
      SD.signOut();
      var e0 = new Error('no session');
      e0.status = 401;
      return Promise.reject(e0);
    }
    return SD.staffGet(ME_PATH + encodeURIComponent(s.user_id)).then(function (rows) {
      if (!rows || !rows.length) {
        SD.signOut();
        var e = new Error('not staff');
        e.status = 403;
        throw e;
      }
      return rows[0];
    });
  }

  function loginScreen(msg) {
    frame('<section class="welcome"><span class="eyebrow">TABLES</span><h1>دخول إدارة الطاولات</h1>' +
      '<p>سجّل بالإيميل والباسورد بتوعك. الصلاحية بتتحدد حسب دورك في المطعم.</p>' +
      '<form id="login"><label>الإيميل<input name="email" type="email" required autocomplete="username"></label>' +
      '<label>الباسورد<input name="password" type="password" required autocomplete="current-password"></label>' +
      '<button class="primary" type="submit">دخول</button></form>' +
      '<p class="warning" id="notice" role="status"' + (msg ? '' : ' hidden') + '>' + esc(msg || '') + '</p></section>');
    var form = root.querySelector('#login');
    form.onsubmit = function (e) {
      e.preventDefault();
      if (busy) return;
      var email = trim(form.querySelector('input[name=email]').value);
      var pass = form.querySelector('input[name=password]').value;
      busy = true;
      notice('جاري الدخول...');
      SD.signIn(email, pass).then(function () {
        form.querySelector('input[name=password]').value = '';
        return loadStaff();
      }).then(function (me) {
        busy = false;
        start(me);
      }, function (err) {
        busy = false;
        form.querySelector('input[name=password]').value = '';
        if (err.status === 403) notice('الحساب ده مش موظف مفعّل. كلّم صاحب المطعم.');
        else notice(T.errorText(err, 'signin'));
      });
    };
  }

  // ---------- data ----------

  function loadAll() {
    return Promise.all([SD.staffGet(TABLES_PATH), SD.staffGet(SESSIONS_PATH)]).then(function (r) {
      views = T.buildTableViews(r[0] || [], r[1] || [], window.location.href);
      return views;
    });
  }

  // ---------- table list screen ----------

  function dashboard() {
    var can = T.canConfigure(staff.role);
    var addForm = can
      ? '<section class="manager-panel"><div class="panel-head"><h2>إضافة طاولة</h2></div>' +
        '<form class="inline-form" id="addTable"><label>رقم الطاولة' +
        '<input name="num" maxlength="16" required autocomplete="off" placeholder="مثال: 12"></label>' +
        '<button class="primary" type="submit">إضافة الطاولة</button></form>' +
        '<p class="muted">بيتعمل كود QR خاص للطاولة دي تلقائي.</p></section>'
      : '<p class="muted">إنت داخل كموظف، تقدر تشوف الطاولات بس. الإضافة والتوقيف للمالك أو المدير.</p>';

    frame('<section class="dashhead"><span class="eyebrow">TABLES</span><h1>الطاولات</h1>' +
      '<p>' + esc(staff.display_name || '') + ' · ' + esc(T.roleLabel(staff.role)) + ' · ' +
      '<a href="table-qr-print.html" target="_blank" rel="noopener">طباعة كروت الـ QR</a></p>' +
      '<button class="switch-guest" type="button" data-act="logout">خروج</button></section>' +
      '<p class="warning" id="notice" role="status" hidden></p>' +
      addForm +
      '<section class="manager-panel"><div class="panel-head"><h2>كل الطاولات</h2>' +
      '<button class="switch-guest" type="button" data-act="reload">تحديث</button></div>' +
      '<div id="rows"></div></section>' +
      '<section class="manager-panel" id="qrPanel" hidden></section>');

    var add = root.querySelector('#addTable');
    if (add) add.onsubmit = function (e) { e.preventDefault(); addTable(add); };
    root.onclick = onClick;
    refresh();
  }

  function onClick(e) {
    var btn = e.target && e.target.closest ? e.target.closest('button[data-act]') : null;
    if (!btn) return;
    var act = btn.getAttribute('data-act');
    var id = btn.getAttribute('data-id');
    if (act === 'logout') { SD.signOut(); loginScreen('خرجت من الحساب.'); }
    else if (act === 'reload') refresh();
    else if (act === 'show') showQr(id);
    else if (act === 'hideqr') { root.querySelector('#qrPanel').hidden = true; }
    else if (act === 'toggle') toggle(id);
  }

  function refresh() {
    var rowsEl = root.querySelector('#rows');
    if (rowsEl) rowsEl.innerHTML = '<p class="muted">جاري تحميل الطاولات...</p>';
    return loadAll().then(paintRows, function (err) {
      if (err.status === 401) { SD.signOut(); loginScreen('انتهت الجلسة. سجّل دخول تاني.'); return; }
      notice(T.errorText(err, 'load'));
      if (rowsEl) rowsEl.innerHTML = '';
    });
  }

  function paintRows() {
    var el = root.querySelector('#rows');
    if (!el) return;
    if (!views.length) {
      el.innerHTML = '<section class="empty">مفيش طاولات لسه. ضيف أول طاولة من فوق.</section>';
      return;
    }
    var can = T.canConfigure(staff.role);
    el.innerHTML = views.map(function (v) {
      var when = v.sessionOpenedAt ? ' · من ' + esc(timeOf(v.sessionOpenedAt)) : '';
      return '<article class="table-row' + (v.isActive ? '' : ' is-off') + '">' +
        '<div class="table-info"><b>طاولة ' + esc(v.number) + '</b>' +
        '<span class="badge ' + v.statusClass + '">' + esc(v.statusLabel) + '</span>' +
        '<small>' + esc(v.sessionLabel) + when + '</small></div>' +
        '<div class="table-actions">' +
        '<button class="switch-guest" type="button" data-act="show" data-id="' + esc(v.id) + '">الكود والرابط</button>' +
        (can
          ? '<button class="' + (v.isActive ? 'danger-button' : 'primary') + '" type="button" data-act="toggle" data-id="' +
            esc(v.id) + '">' + (v.isActive ? 'توقيف الطاولة' : 'تفعيل الطاولة') + '</button>'
          : '') +
        '</div></article>';
    }).join('');
  }

  function showQr(id) {
    var v = findView(id);
    var panel = root.querySelector('#qrPanel');
    if (!v || !panel) return;
    panel.hidden = false;
    if (!v.qrReady) {
      panel.innerHTML = '<div class="panel-head"><h2>طاولة ' + esc(v.number) + '</h2>' +
        '<button class="switch-guest" type="button" data-act="hideqr">قفل</button></div>' +
        '<p class="warning">الطاولة دي مالهاش كود صالح. كلّم المطور.</p>';
      return;
    }
    var svg;
    try {
      svg = T.qrSvg(v.link, 'QR code');
    } catch (err) {
      notice('مقدرناش نعمل الكود دلوقتي. جرب تاني.');
      return;
    }
    panel.innerHTML = '<div class="panel-head"><h2>طاولة ' + esc(v.number) + '</h2>' +
      '<button class="switch-guest" type="button" data-act="hideqr">قفل</button></div>' +
      '<div class="qr-box">' + svg + '</div>' +
      '<p class="muted">الرابط اللي جوه الكود:</p>' +
      '<p class="link-text" dir="ltr">' + esc(v.link) + '</p>' +
      '<p class="muted">اطبع الكود وحطه على الطاولة. لو الرابط اتغير، اطبع الكود تاني.</p>';
    panel.scrollIntoView({ block: 'start' });
  }

  function addTable(form) {
    if (busy) return;
    var input = form.querySelector('input[name=num]');
    var check = T.checkTableNumber(input.value);
    if (!check.ok) {
      if (check.reason === 'too_long') notice('الرقم لازم يكون 16 حرف أو أقل.');
      else if (check.reason === 'bad_chars') notice('الرقم فيه حروف مش مسموحة. استخدم أرقام وحروف بس.');
      else notice('اكتب رقم الطاولة الأول.');
      return;
    }
    if (T.isDuplicateNumber(views, check.value)) {
      notice('رقم الطاولة ده موجود قبل كده. اختار رقم تاني.');
      return;
    }
    var token;
    try {
      token = T.generateQrToken();
    } catch (err) {
      notice('المتصفح ده مش بيدعم الأمان المطلوب للكود. جرب متصفح تاني.');
      return;
    }
    busy = true;
    notice('جاري إضافة الطاولة...');
    SD.staffPost('dining_tables', {
      restaurant_id: staff.restaurant_id,
      table_number: check.value,
      qr_token: token
    }).then(function () {
      busy = false;
      input.value = '';
      return refresh().then(function () { notice('تمت إضافة طاولة ' + check.value + '.'); });
    }, function (err) {
      busy = false;
      notice(T.errorText(err, 'add'));
    });
  }

  function toggle(id) {
    if (busy || !SD.UUID_RE.test(String(id || ''))) return;
    var v = findView(id);
    if (!v) return;
    var next = !v.isActive;
    if (!next && v.hasSession &&
        !window.confirm('فيه ضيوف قاعدين على الطاولة دي دلوقتي. لو وقفتها، مش هيقدروا يطلبوا لحد ما تفعّلها تاني. تكمل؟')) {
      return;
    }
    busy = true;
    notice(next ? 'جاري تفعيل الطاولة...' : 'جاري توقيف الطاولة...');
    SD.staffPatch('dining_tables', 'id=eq.' + encodeURIComponent(id), { is_active: next }).then(function () {
      busy = false;
      return refresh().then(function () {
        notice(next ? 'الطاولة ' + v.number + ' اتفعّلت.' : 'الطاولة ' + v.number + ' اتوقفت.');
      });
    }, function (err) {
      busy = false;
      notice(T.errorText(err, 'toggle'));
    });
  }

  // ---------- printable sheet (table-qr-print.html) ----------

  function printSheet() {
    root.innerHTML = '<div class="print-toolbar no-print"><a href="manager-tables.html">رجوع للطاولات</a>' +
      '<button class="primary" type="button" id="doPrint">طباعة</button></div>' +
      '<p class="warning no-print" id="notice" role="status" hidden></p>' +
      '<div class="print-sheet" id="sheet"><p class="muted no-print">جاري تحميل الكروت...</p></div>';
    root.querySelector('#doPrint').onclick = function () { window.print(); };
    loadAll().then(function () {
      var list = T.printableTables(views);
      var sheet = root.querySelector('#sheet');
      if (!list.length) {
        sheet.innerHTML = '<p class="muted no-print">مفيش طاولات مفعّلة نطبع ليها كروت.</p>';
        return;
      }
      sheet.innerHTML = list.map(function (v) {
        return '<article class="qr-card"><div class="qr-title">طاولة</div>' +
          '<div class="qr-number">' + esc(v.number) + '</div>' +
          '<div class="qr-code">' + T.qrSvg(v.link, 'QR code') + '</div>' +
          '<div class="qr-hint">امسح الكود عشان تشوف المنيو وتطلب</div></article>';
      }).join('');
    }, function (err) {
      if (err.status === 401) { SD.signOut(); loginScreen('انتهت الجلسة. سجّل دخول تاني.'); return; }
      notice(T.errorText(err, 'load'));
    });
  }

  // ---------- start ----------

  function start(me) {
    staff = me;
    if (isPrint) { printSheet(); return; }
    dashboard();
  }

  function boot() {
    var mode = SD.mode();
    if (mode === 'fallback') {
      setupScreen('إدارة الطاولات بتحتاج قاعدة البيانات مربوطة، والإعدادات لسه فاضية.');
      return;
    }
    if (mode === 'error') {
      setupScreen('إعدادات الربط ناقصة أو غلط (الرابط أو المفتاح).');
      return;
    }
    if (!SD.loadSession()) { loginScreen(''); return; }
    loadStaff().then(start, function (err) {
      if (err.status === 401 || err.status === 403) {
        SD.signOut();
        loginScreen(err.status === 403 ? 'الحساب ده مش موظف مفعّل. كلّم صاحب المطعم.' : 'انتهت الجلسة. سجّل دخول تاني.');
        return;
      }
      loginScreen('مفيش اتصال دلوقتي. سجّل دخول تاني بعد شوية.');
    });
  }

  boot();
})();
