// SKYOWN manager board in database mode (manager.html). Owner and manager sign in and see each table
// as open (with its running bill) or free. A table closed by a waiter shows as free within a few seconds.
// Needs assets/supabase-config.js and assets/supabase-client.js. In fallback mode manager.js does the work.
(function () {
  'use strict';

  var SD = window.SkyownDb;
  var root = document.getElementById('managerRoot');
  if (!SD || !root || SD.mode() !== 'db') return;

  var ADMIN_ROLES = ['owner', 'manager'];
  var ROLE_LABELS = { owner: 'صاحب المطعم', manager: 'مدير' };
  var POLL_MS = 4000;
  var RETRY_MS = 6000;

  var timer = null;
  var on = false;
  var busy = false;
  var notice = '';
  var st = { view: 'login', staff: null, tables: [], open: {}, updated: '' };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function money(n) { return String(Math.round(Number(n || 0) * 100) / 100); }
  function timeOf(iso) {
    try { return new Date(iso).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; }
  }
  function trimStr(v) { return String(v == null ? '' : v).replace(/^\s+|\s+$/g, ''); }

  function header() {
    return '<header class="top"><img src="assets/brand.png" alt="SKYOWN"><div><b>SKYOWN</b><small>شاشة الإدارة</small></div>' +
      '<nav><a href="waiter.html">شاشة الويتر</a><a href="kitchen.html">شاشة المطبخ</a></nav></header>';
  }
  function noticeHtml() {
    return notice ? '<p class="warning" role="status">' + esc(notice) + '</p>' : '';
  }

  function loginView() {
    return header() + '<section class="welcome"><span class="eyebrow">MANAGER</span><h1>دخول الإدارة</h1>' +
      '<p>الشاشة دي للمدير وصاحب المطعم. الموظفين بيدخلوا من شاشة الويتر.</p>' +
      '<form id="mlogin"><label>الإيميل<input name="email" type="email" required autocomplete="username"></label>' +
      '<label>الباسورد<input name="password" type="password" required autocomplete="current-password"></label>' +
      '<button class="primary" type="submit">دخول</button></form>' + noticeHtml() + '</section>';
  }

  function boardView() {
    var tables = st.tables;
    var openCount = 0, total = 0;
    var cards = tables.map(function (t) {
      var s = st.open[t.id];
      if (s) {
        openCount++;
        total += Number(s.total_egp) || 0;
        return '<article class="floor-table"><header><h2>طاولة ' + esc(t.table_number) + '</h2><span class="badge live">مفتوحة</span></header>' +
          '<p class="muted">من ' + esc(timeOf(s.opened_at)) + ' · ' + esc(s.order_count) + ' طلب</p>' +
          '<b>' + esc(money(s.total_egp)) + ' ج.م</b></article>';
      }
      return '<article class="floor-table"><header><h2>طاولة ' + esc(t.table_number) + '</h2><span class="badge done">فاضية</span></header>' +
        '<p class="muted">مفيش حساب مفتوح</p></article>';
    }).join('');
    if (!tables.length) cards = '<section class="empty">مفيش طاولات مفعّلة.</section>';
    return header() +
      '<section class="dashhead"><span class="eyebrow">LIVE</span><h1>الطاولات</h1>' +
      '<p>' + esc(st.staff.display_name || '') + ' · ' + esc(ROLE_LABELS[st.staff.role] || '') +
      ' · آخر تحديث <span>' + esc(st.updated) + '</span></p>' +
      '<button class="switch-guest" type="button" data-act="logout">خروج</button></section>' +
      noticeHtml() +
      '<div class="manager-stats"><article><span>طاولات مفتوحة</span><b>' + openCount + '</b></article>' +
      '<article><span>طاولات فاضية</span><b>' + (tables.length - openCount) + '</b></article>' +
      '<article><span>إجمالي الحسابات المفتوحة</span><b>' + esc(money(total)) + ' ج.م</b></article></div>' +
      '<section class="manager-panel"><h2>الطاولات</h2><div class="floor-grid">' + cards + '</div></section>';
  }

  function render() {
    if (st.view === 'login') root.innerHTML = loginView();
    else root.innerHTML = boardView();
  }

  function show(view, msg) {
    st.view = view;
    notice = msg || '';
    render();
  }

  // ---------- data ----------

  function loadBoard() {
    return Promise.all([
      SD.staffGet('/rest/v1/dining_tables?select=id,table_number&is_active=eq.true&order=table_number.asc'),
      SD.staffGet('/rest/v1/table_sessions?select=id,table_id,opened_at&closed_at=is.null'),
      SD.staffGet('/rest/v1/table_session_overview?select=session_id,table_id,order_count,total_egp&is_open=eq.true')
    ]).then(function (r) {
      var tables = (r[0] || []).slice().sort(function (a, b) {
        return String(a.table_number).localeCompare(String(b.table_number), 'ar', { numeric: true });
      });
      var totals = {};
      (r[2] || []).forEach(function (row) { totals[row.session_id] = row; });
      var open = {};
      (r[1] || []).forEach(function (s) {
        var t = totals[s.id] || {};
        open[s.table_id] = { opened_at: s.opened_at, order_count: t.order_count || 0, total_egp: t.total_egp || 0 };
      });
      st.tables = tables;
      st.open = open;
      st.updated = timeOf(new Date().toISOString());
    });
  }

  // Staff row for the signed-in user; only owner and manager may use this page.
  function verifyStaff() {
    var s = SD.loadSession();
    if (!s || !s.user_id) {
      var e0 = new Error('no session');
      e0.status = 401;
      return Promise.reject(e0);
    }
    return SD.staffGet('/rest/v1/staff_members?select=id,display_name,role&is_active=eq.true&auth_user_id=eq.' +
      encodeURIComponent(s.user_id)).then(function (rows) {
      if (!rows || !rows.length) {
        var e = new Error('not staff');
        e.status = 403;
        throw e;
      }
      return rows[0];
    });
  }

  // ---------- polling ----------

  function stop() { if (timer) { clearTimeout(timer); timer = null; } }

  function poll() {
    stop();
    if (!on) return;
    loadBoard().then(function () {
      if (st.view === 'board') render();
      if (on) timer = setTimeout(poll, POLL_MS);
    }, function (err) {
      if (!on) return;
      if (err.status === 401 || err.status === 403) { endSession('انتهت الجلسة. سجّل دخول تاني.'); return; }
      notice = 'مفيش اتصال دلوقتي. هنحاول تاني.';
      if (st.view === 'board') render();
      timer = setTimeout(poll, RETRY_MS);
    });
  }

  function endSession(msg) {
    on = false;
    stop();
    SD.signOut();
    st.staff = null;
    show('login', msg);
  }

  function enterBoard(staff) {
    st.staff = staff;
    on = true;
    st.view = 'board';
    notice = '';
    render();
    poll();
  }

  // ---------- actions ----------

  function doLogin(form) {
    if (busy) return;
    busy = true;
    var email = trimStr(form.querySelector('input[name=email]').value);
    var pwField = form.querySelector('input[name=password]');
    var pass = pwField.value;
    notice = 'جاري الدخول...';
    render();
    SD.signIn(email, pass).then(function () {
      pwField.value = '';
      return verifyStaff();
    }).then(function (staff) {
      busy = false;
      if (ADMIN_ROLES.indexOf(staff.role) === -1) {
        SD.signOut();
        show('login', 'شاشة الإدارة للمدير وصاحب المطعم بس. الموظفين يدخلوا من شاشة الويتر.');
        return;
      }
      enterBoard(staff);
    }, function (err) {
      busy = false;
      if (pwField) pwField.value = '';
      if (err.status === 403) show('login', 'الحساب ده مش موظف مفعّل. كلّم صاحب المطعم.');
      else if (err.status === 400 || err.status === 401) show('login', 'الإيميل أو الباسورد غلط.');
      else if (err.status === 0) show('login', 'مفيش اتصال بالإنترنت دلوقتي. جرب تاني.');
      else show('login', 'حصلت مشكلة، جرب تاني.');
    });
  }

  root.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
    if (!b || !root.contains(b)) return;
    if (b.getAttribute('data-act') === 'logout') {
      on = false;
      stop();
      SD.signOut();
      st.staff = null;
      show('login');
    }
  });

  root.addEventListener('submit', function (e) {
    if (e.target && e.target.id === 'mlogin') {
      e.preventDefault();
      doLogin(e.target);
    }
  });

  // ---------- start ----------

  function init() {
    if (!SD.loadSession()) { show('login'); return; }
    verifyStaff().then(function (staff) {
      if (ADMIN_ROLES.indexOf(staff.role) === -1) {
        SD.signOut();
        show('login', 'شاشة الإدارة للمدير وصاحب المطعم بس. الموظفين يدخلوا من شاشة الويتر.');
        return;
      }
      enterBoard(staff);
    }, function (err) {
      if (err.status === 401 || err.status === 403) {
        SD.signOut();
        show('login', err.status === 403 ? 'الحساب ده مش موظف مفعّل. كلّم صاحب المطعم.' : 'انتهت الجلسة. سجّل دخول تاني.');
        return;
      }
      show('login', 'مفيش اتصال دلوقتي. سجّل دخول تاني بعد شوية.');
    });
  }

  init();
}());
