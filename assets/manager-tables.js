// SKYOWN table management (manager-tables.html) and the printable QR sheet (table-qr-print.html).
// Uses the same staff sign-in and session as the kitchen screen (assets/supabase-client.js).
// Needs assets/supabase-client.js, assets/manager-tables-logic.js and assets/vendor/qrcode-generator.js.
// Daily closed-bill card and open-table details need assets/reports-logic.js and assets/guest-label.js
// (only the dashboard uses them, so the printable sheet still works without them).
(function () {
  'use strict';

  var SD = window.SkyownDb;
  var T = window.SkyownTables;
  var RPT = window.SkyownReports || null;
  var GL = window.SkyownGuestLabel || null;
  var root = document.getElementById('root');
  if (!SD || !T || !root) return;

  var isPrint = (document.body && document.body.getAttribute('data-page')) === 'print';
  var TABLES_PATH = '/rest/v1/dining_tables?select=id,table_number,is_active,qr_token&deleted_at=is.null&order=table_number.asc';
  var SESSIONS_PATH = '/rest/v1/table_sessions?select=id,table_id,opened_at,closed_at&closed_at=is.null';
  var OPEN_SUMMARY_PATH = '/rest/v1/table_session_overview?select=session_id,table_id,opened_at,order_count,total_egp&closed_at=is.null&limit=500';
  var ME_PATH = '/rest/v1/staff_members?select=display_name,role,restaurant_id&is_active=eq.true&auth_user_id=eq.';
  var TZ = 'Africa/Cairo';

  var ORDER_LABELS = {
    new: 'وصل للمطبخ', accepted: 'استلمه المطبخ', preparing: 'قيد التحضير',
    ready: 'جاهز للتقديم', served: 'تم التقديم', cancelled: 'ملغي'
  };
  var ORDER_BADGE = { new: 'new', accepted: 'live', preparing: 'live', ready: 'ready', served: 'done', cancelled: 'done' };

  var staff = null;   // { display_name, role, restaurant_id }
  var views = [];     // table views from SkyownTables.buildTableViews
  var busy = false;
  var openByTable = {}; // table id -> { sessionId, orderCount, totalCents } for open sessions
  var daily = null;     // { label, summary, error } for the Cairo day card
  var sheetSeq = 0;
  var sheetOpen = false;
  var keyBound = false;
  var editingId = null; // table whose number is being changed (inline form), or null

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function trim(s) { return String(s || '').replace(/^\s+|\s+$/g, ''); }
  function timeOf(iso) {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit', timeZone: TZ });
    } catch (e) { return ''; }
  }
  function money(cents) {
    return RPT ? RPT.formatMoney(cents) : String(cents);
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
    closeSheet();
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

  // Order count and running total of every open table (from the overview view).
  function loadOpenSummaries() {
    return SD.staffGet(OPEN_SUMMARY_PATH).then(function (rows) {
      var map = {};
      (rows || []).forEach(function (r) {
        var s = RPT.openTableSummary(r);
        map[String(r.table_id)] = { sessionId: String(r.session_id), orderCount: s.orderCount, totalCents: s.totalCents };
      });
      openByTable = map;
    });
  }

  // Sessions closed on today's Cairo calendar day. Never rejects: the error is shown on the card.
  function loadDaily() {
    var now = Date.now();
    var range = RPT.cairoDayRange(now);
    var label = RPT.dayLabelAr(now);
    var path = '/rest/v1/table_session_overview?select=session_id,table_id,table_number,closed_at,total_egp' +
      '&closed_at=gte.' + encodeURIComponent(new Date(range.startMs).toISOString()) +
      '&closed_at=lt.' + encodeURIComponent(new Date(range.endMs).toISOString()) +
      '&order=closed_at.asc&limit=1000';
    return SD.staffGet(path).then(function (rows) {
      daily = { label: label, summary: RPT.summarizeClosed(rows || [], range.startMs, range.endMs), error: null };
    }, function (err) {
      daily = { label: label, summary: null, error: err };
    });
  }

  // All orders of one session, cancelled ones included (they are marked, not counted).
  function detailsPath(sessionId) {
    return '/rest/v1/orders?select=id,status,placed_at,guest_note,guests(display_name),' +
      'order_items(item_name_ar,item_name_en,quantity,status,unit_price_egp,kitchen_note)' +
      '&session_id=eq.' + encodeURIComponent(sessionId) + '&order=placed_at.asc&limit=200';
  }

  // ---------- table list screen ----------

  function dashboard() {
    var can = T.canConfigure(staff.role);
    var addForm = can
      ? '<section class="manager-panel"><div class="panel-head"><h2>إضافة طاولة</h2></div>' +
        '<form class="inline-form" id="addTable"><label>رقم الطاولة' +
        '<input name="num" maxlength="16" required autocomplete="off" inputmode="numeric" placeholder="مثال: 12"></label>' +
        '<button class="primary" type="submit">إضافة الطاولة</button></form>' +
        '<p class="muted">الرقم أرقام إنجليزي بس (من 0 لحد 9). بيتعمل كود QR خاص للطاولة دي تلقائي.</p></section>'
      : '<p class="muted">إنت داخل كموظف، تقدر تشوف الطاولات بس. الإضافة والتوقيف للمالك أو المدير.</p>';

    frame('<section class="dashhead"><span class="eyebrow">TABLES</span><h1>الطاولات</h1>' +
      '<p>' + esc(staff.display_name || '') + ' · ' + esc(T.roleLabel(staff.role)) + ' · ' +
      '<a href="table-qr-print.html" target="_blank" rel="noopener">طباعة كروت الـ QR</a></p>' +
      '<button class="switch-guest" type="button" data-act="logout">خروج</button></section>' +
      '<p class="warning" id="notice" role="status" hidden></p>' +
      '<section class="manager-panel daily-card" id="dailyCard"><p class="muted">جاري تحميل الحسابات...</p></section>' +
      addForm +
      '<section class="manager-panel"><div class="panel-head"><h2>كل الطاولات</h2>' +
      '<button class="switch-guest" type="button" data-act="reload">تحديث</button></div>' +
      '<div id="rows"></div></section>' +
      '<section class="manager-panel" id="qrPanel" hidden></section>' +
      '<div id="sheetHost" hidden></div>');

    var add = root.querySelector('#addTable');
    if (add) add.onsubmit = function (e) { e.preventDefault(); addTable(add); };
    root.onclick = onClick;
    if (!keyBound) {
      keyBound = true;
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && sheetOpen) closeSheet();
      });
    }
    refresh();
  }

  function onClick(e) {
    var btn = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
    if (!btn) return;
    var act = btn.getAttribute('data-act');
    var id = btn.getAttribute('data-id');
    if (act === 'logout') { SD.signOut(); loginScreen('خرجت من الحساب.'); }
    else if (act === 'reload' || act === 'daily') refresh();
    else if (act === 'show') showQr(id);
    else if (act === 'hideqr') { root.querySelector('#qrPanel').hidden = true; }
    else if (act === 'toggle') toggle(id);
    else if (act === 'edit') { editingId = id; paintRows(); }
    else if (act === 'canceledit') { editingId = null; paintRows(); }
    else if (act === 'delete') removeTable(id);
    else if (act === 'details') openSheet(id);
    else if (act === 'closesheet') closeSheet();
  }

  function refresh() {
    var rowsEl = root.querySelector('#rows');
    if (rowsEl) rowsEl.innerHTML = '<p class="muted">جاري تحميل الطاولات...</p>';
    return Promise.all([loadAll(), loadOpenSummaries(), loadDaily()]).then(function () {
      paintDaily();
      paintRows();
    }, function (err) {
      if (err.status === 401) { SD.signOut(); loginScreen('انتهت الجلسة. سجّل دخول تاني.'); return; }
      notice(T.errorText(err, 'load'));
      if (rowsEl) rowsEl.innerHTML = '';
    });
  }

  // ---------- daily closed-bill card ----------

  function dailyHead(label) {
    return '<div class="panel-head"><div><h2>الطاولات اللي اتقفلت النهارده</h2>' +
      '<small class="muted">' + esc(label || '') + ' · بتوقيت القاهرة</small></div>' +
      '<button class="switch-guest" type="button" data-act="daily">تحديث</button></div>';
  }

  function paintDaily() {
    var el = root.querySelector('#dailyCard');
    if (!el || !RPT) return;
    if (!daily) { el.innerHTML = dailyHead('') + '<p class="muted">جاري تحميل الحسابات...</p>'; return; }
    var list = el.querySelector('.daily-list');
    var wasOpen = !!(list && list.open);
    var body;
    if (daily.error) {
      body = '<p class="warning">' + esc(T.errorText(daily.error, 'load')) + '</p>';
    } else {
      var s = daily.summary;
      body = '<div class="daily-stats"><article><span>عدد الطاولات</span><b>' + s.count + '</b></article>' +
        '<article><span>إجمالي الحسابات</span><b class="money">' + esc(money(s.totalCents)) + '</b></article></div>';
      if (!s.count) {
        body += '<p class="muted">مفيش طاولات اتقفلت النهارده لحد دلوقتي.</p>';
      } else {
        body += '<details class="daily-list"' + (wasOpen ? ' open' : '') + '><summary>تفاصيل كل طاولة</summary><ul>' +
          s.tables.map(function (t) {
            return '<li><span>طاولة ' + esc(t.tableNumber) + ' · اتقفلت ' + esc(timeOf(t.closedAt)) + '</span>' +
              '<b>' + esc(money(t.totalCents)) + '</b></li>';
          }).join('') + '</ul></details>';
      }
    }
    el.innerHTML = dailyHead(daily.label) + body;
  }

  // ---------- table rows with the open-table marker ----------

  function paintRows() {
    var el = root.querySelector('#rows');
    if (!el) return;
    if (!views.length) {
      el.innerHTML = '<section class="empty">مفيش طاولات لسه. ضيف أول طاولة من فوق.</section>';
      return;
    }
    var can = T.canConfigure(staff.role);
    el.innerHTML = views.map(function (v) {
      if (can && editingId === v.id) {
        return '<article class="table-row edit-row"><form class="inline-form edit-form" data-edit="' + esc(v.id) + '">' +
          '<label>رقم الطاولة الجديد<input name="num" maxlength="16" required autocomplete="off" inputmode="numeric" value="' +
          esc(v.number) + '"></label>' +
          '<button class="primary" type="submit">حفظ الرقم</button>' +
          '<button class="switch-guest" type="button" data-act="canceledit">إلغاء</button>' +
          '</form><p class="muted">الكود (QR) بتاع الطاولة مش هيتغيّر.</p></article>';
      }
      var when = v.sessionOpenedAt ? ' · من ' + esc(timeOf(v.sessionOpenedAt)) : '';
      var marker = '';
      if (v.hasSession) {
        var sum = openByTable[v.id] || { orderCount: 0, totalCents: 0 };
        marker = '<button class="open-marker" type="button" data-act="details" data-id="' + esc(v.id) + '">' +
          '<span class="open-tag">مفتوحة</span>' +
          '<span>' + sum.orderCount + ' طلب</span>' +
          '<span class="open-total">' + esc(money(sum.totalCents)) + '</span>' +
          '<small>اضغط عشان تشوف التفاصيل</small></button>';
      }
      return '<article class="table-row' + (v.isActive ? '' : ' is-off') + '">' +
        '<div class="table-info"><b>طاولة ' + esc(v.number) + '</b>' +
        '<span class="badge ' + v.statusClass + '">' + esc(v.statusLabel) + '</span>' +
        '<small>' + esc(v.sessionLabel) + when + '</small>' + marker + '</div>' +
        '<div class="table-actions">' +
        '<button class="switch-guest" type="button" data-act="show" data-id="' + esc(v.id) + '">الكود والرابط</button>' +
        (can
          ? '<button class="switch-guest" type="button" data-act="edit" data-id="' + esc(v.id) + '">تعديل الرقم</button>' +
            '<button class="' + (v.isActive ? 'danger-button' : 'primary') + '" type="button" data-act="toggle" data-id="' +
            esc(v.id) + '">' + (v.isActive ? 'توقيف الطاولة' : 'تفعيل الطاولة') + '</button>' +
            '<button class="danger-button" type="button" data-act="delete" data-id="' + esc(v.id) + '">امسح الطاولة</button>'
          : '') +
        '</div></article>';
    }).join('');
    el.querySelectorAll('form[data-edit]').forEach(function (f) {
      f.onsubmit = function (e) { e.preventDefault(); saveRename(f.getAttribute('data-edit'), f); };
    });
    var focusIn = el.querySelector('.edit-form input');
    if (focusIn) focusIn.focus();
  }

  // ---------- open-table details sheet ----------

  function sheetOrderHtml(o) {
    var status = o.status || '';
    var items = o.items.map(function (it) {
      var right = it.cancelled ? '<b class="cancel-tag">ملغي</b>' : '<b>' + esc(money(it.lineCents)) + '</b>';
      return '<li><span>' + esc(it.name) + ' × ' + it.quantity +
        '<small>' + esc(money(it.unitCents)) + ' للقطعة</small></span>' + right + '</li>';
    }).join('');
    var foot = o.cancelled
      ? '<span class="cancel-tag">طلب ملغي، مش داخل الحساب</span>'
      : '<span>حساب الطلب</span><b>' + esc(money(o.totalCents)) + '</b>';
    return '<article class="sheet-order' + (o.cancelled ? ' is-cancelled' : '') + '">' +
      '<header><div><b>' + esc(o.guestName) + '</b><small>' + esc(timeOf(o.placedAt)) + '</small></div>' +
      '<span class="badge ' + (ORDER_BADGE[status] || 'done') + '">' + esc(ORDER_LABELS[status] || status) + '</span></header>' +
      (o.note ? '<p class="order-note">ملاحظة الضيف: ' + esc(o.note) + '</p>' : '') +
      '<ul>' + items + '</ul>' +
      '<footer>' + foot + '</footer></article>';
  }

  function sheetHtml(d) {
    var head = '<p class="muted">فتحت الساعة ' + esc(timeOf(d.openedAt)) + ' · ' + d.activeOrderCount + ' طلب شغّال</p>';
    var list = d.orders.length
      ? d.orders.map(sheetOrderHtml).join('')
      : '<p class="muted">لسه مفيش طلبات على الطاولة دي.</p>';
    return head + list +
      '<div class="sheet-total"><span>الإجمالي على الطاولة</span><b>' + esc(money(d.totalCents)) + '</b></div>';
  }

  function openSheet(tableId) {
    var v = findView(tableId);
    var host = root.querySelector('#sheetHost');
    if (!v || !host || !RPT) return;
    var sum = openByTable[tableId];
    if (!sum) { notice('الطاولة دي مش مفتوحة دلوقتي.'); return; }
    var seq = ++sheetSeq;
    sheetOpen = true;
    host.hidden = false;
    host.innerHTML = '<div class="sheet-backdrop" data-act="closesheet"></div>' +
      '<section class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheetTitle">' +
      '<div class="sheet-head"><h2 id="sheetTitle">طاولة ' + esc(v.number) + '</h2>' +
      '<button class="switch-guest" type="button" data-act="closesheet">قفل</button></div>' +
      '<div id="sheetBody"><p class="muted">جاري تحميل الطلبات...</p></div></section>';
    root.querySelector('.sheet-head button').focus();

    SD.staffGet(detailsPath(sum.sessionId)).then(function (rows) {
      var body = root.querySelector('#sheetBody');
      if (seq !== sheetSeq || !sheetOpen || !body) return;
      var details = RPT.buildSessionDetails(
        { id: sum.sessionId, table_number: v.number, opened_at: v.sessionOpenedAt },
        rows || [],
        GL ? GL.guestLabel : null
      );
      body.innerHTML = sheetHtml(details);
    }, function (err) {
      var body = root.querySelector('#sheetBody');
      if (seq !== sheetSeq || !sheetOpen || !body) return;
      if (err.status === 401) { SD.signOut(); loginScreen('انتهت الجلسة. سجّل دخول تاني.'); return; }
      body.innerHTML = '<p class="warning">' + esc(T.errorText(err, 'load')) + '</p>';
    });
  }

  function closeSheet() {
    sheetOpen = false;
    sheetSeq++;
    var host = root.querySelector('#sheetHost');
    if (host) { host.hidden = true; host.innerHTML = ''; }
  }

  // ---------- QR panel ----------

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

  // ---------- rename and delete (owner and manager only; the database checks again) ----------

  function saveRename(id, form) {
    if (busy) return;
    var v = findView(id);
    var input = form.querySelector('input[name=num]');
    if (!v || !input) return;
    var check = T.checkTableNumber(input.value);
    if (!check.ok) { notice(T.numberProblemText(check.reason)); input.focus(); return; }
    if (check.value === v.number) {
      editingId = null;
      paintRows();
      notice('الرقم زي ما هو.');
      return;
    }
    if (T.isDuplicateNumber(views, check.value)) {
      notice('رقم الطاولة ده موجود قبل كده. اختار رقم تاني.');
      input.focus();
      return;
    }
    busy = true;
    notice('جاري حفظ الرقم...');
    SD.staffRpc('staff_rename_table', { p_table_id: id, p_table_number: check.value }).then(function () {
      busy = false;
      editingId = null;
      return refresh().then(function () {
        notice('الطاولة بقت ' + check.value + '. لو الكارت اتطبع قبل كده، الكود لسه شغال بس الرقم المكتوب عليه قديم، اطبعه تاني.');
      });
    }, function (err) {
      busy = false;
      if (err.status === 401) { SD.signOut(); loginScreen('انتهت الجلسة. سجّل دخول تاني.'); return; }
      notice(T.errorText(err, 'rename'));
      input.focus();
    });
  }

  function removeTable(id) {
    if (busy) return;
    var v = findView(id);
    if (!v) return;
    if (v.hasSession) {
      notice('فيه جلسة مفتوحة على الطاولة دي دلوقتي. اقفلها الأول وبعدين امسحها.');
      return;
    }
    if (!window.confirm(T.deleteConfirmText(v.number))) return;
    busy = true;
    notice('جاري مسح الطاولة...');
    SD.staffRpc('staff_delete_table', { p_table_id: id }).then(function (res) {
      busy = false;
      if (editingId === id) editingId = null;
      var mode = res && res.mode === 'hidden' ? 'hidden' : 'deleted';
      return refresh().then(function () { notice(T.deleteOutcomeText(mode, v.number)); });
    }, function (err) {
      busy = false;
      if (err.status === 401) { SD.signOut(); loginScreen('انتهت الجلسة. سجّل دخول تاني.'); return; }
      notice(T.errorText(err, 'delete'));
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
