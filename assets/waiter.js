// SKYOWN waiter screen (waiter.html). Floor, manager and owner staff sign in here to see the tables,
// open a table, add orders from the menu, and close the bill after the guest pays.
// Needs assets/supabase-config.js, assets/supabase-client.js and assets/waiter-logic.js.
// Database calls are the staff functions from server/db/005_waiter_actions.sql.
(function () {
  'use strict';

  var SD = window.SkyownDb;
  var L = window.SkyownWaiterLogic;
  var GL = window.SkyownGuestLabel;
  var root = document.getElementById('root');
  if (!root) return;
  if (!SD || !L || !GL) {
    root.innerHTML = '<main class="app"><section class="welcome"><h1>الصفحة مش جاهزة</h1><p>حدّث الصفحة وجرب تاني.</p></section></main>';
    return;
  }

  var POLL_MS = 4000;
  var RETRY_MS = 6000;
  var FLASH_MS = 8000;
  var MENU_PATH = '/rest/v1/menu_categories?select=source_key,name_ar,name_en,sort_order,' +
    'menu_items(id,name_ar,name_en,price_egp,subheading,description_ar,sort_order,is_available)' +
    '&is_active=eq.true&order=sort_order.asc&menu_items.order=sort_order.asc';
  var ORDER_LABELS = { 'new': 'وصل للمطبخ', accepted: 'استلمه المطبخ', preparing: 'قيد التحضير', ready: 'جاهز للتقديم', served: 'تم التقديم', cancelled: 'ملغي' };
  var ITEM_LABELS = { 'new': 'وصل', preparing: 'قيد التحضير', ready: 'جاهز', served: 'تم التقديم', cancelled: 'ملغي' };

  var timer = null;
  var busy = false;      // one database action at a time
  var on = false;        // signed in and allowed to use the screen
  var flashText = '';
  var flashUntil = 0;
  var st = {
    view: 'login',       // login | board | session | menu
    staff: null,
    denied: false,
    tables: [],
    open: {},            // table_id -> { session_id, opened_at, order_count, total_egp }
    sessionId: null,
    tableNumber: '',
    orders: [],
    total: 0,
    loaded: false,
    menu: null,
    cat: 'all',
    query: '',
    cart: [],
    review: false,
    guestNote: ''
  };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function timeOf(iso) {
    try { return new Date(iso).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; }
  }
  function badgeFor(status) {
    if (status === 'new') return 'new';
    if (status === 'ready') return 'ready';
    if (status === 'served' || status === 'cancelled') return 'done';
    return 'live';
  }

  function frame(inner) {
    root.innerHTML = '<main class="app"><header class="top"><img src="assets/brand.png" alt="SKYOWN">' +
      '<div><b>SKYOWN</b><small>شاشة الويتر</small></div></header>' + inner + '</main>';
  }

  // Short messages (errors, confirmations). Board and session refresh every few seconds,
  // so a short message fades on its own; login messages stay until the next try.
  function setFlash(text, persist) {
    flashText = text || '';
    flashUntil = persist ? Infinity : Date.now() + FLASH_MS;
    var el = document.getElementById('notice');
    if (el) {
      el.textContent = flashText;
      el.hidden = !flashText;
    }
  }
  function noticeHtml() {
    var live = flashText && Date.now() < flashUntil;
    return '<p class="warning" id="notice" role="status"' + (live ? '' : ' hidden') + '>' + esc(live ? flashText : '') + '</p>';
  }

  function stopTimer() { if (timer) { clearTimeout(timer); timer = null; } }
  function later(fn, ms) { stopTimer(); timer = setTimeout(fn, ms); }

  // ---------- views ----------

  function errorView() {
    frame('<section class="welcome"><h1>الربط بقاعدة البيانات فيه مشكلة</h1>' +
      '<p>إعدادات الربط ناقصة أو غلط. كلّم اللي جهز الموقع يراجع ملف الإعدادات.</p></section>');
  }

  function fallbackView() {
    frame('<section class="welcome"><h1>الشاشة دي محتاجة ربط قاعدة البيانات</h1>' +
      '<p>الموقع شغال دلوقتي من غير ربط، فالويتر مش هيقدر يفتح طاولات أو يبعت طلبات.</p></section>');
  }

  function loginView() {
    return '<section class="welcome"><span class="eyebrow">WAITER</span><h1>دخول الويتر</h1>' +
      '<p>سجّل بالإيميل والباسورد بتوع الموظف اللي صاحب المطعم عمله.</p>' +
      '<form id="login"><label>الإيميل<input name="email" type="email" required autocomplete="username"></label>' +
      '<label>الباسورد<input name="password" type="password" required autocomplete="current-password"></label>' +
      '<button class="primary" type="submit">دخول</button></form>' + noticeHtml() + '</section>';
  }

  function deniedView() {
    return '<section class="welcome"><span class="eyebrow">WAITER</span><h1>الشاشة دي للصالة</h1>' +
      '<p>حساب المطبخ بيفتح شاشة المطبخ. شاشة الويتر للصالة والإدارة بس.</p>' +
      '<button class="primary" type="button" data-act="logout">خروج</button></section>';
  }

  function boardView() {
    var openCount = 0;
    var cards = st.tables.map(function (t) {
      var s = st.open[t.id];
      if (s) {
        openCount++;
        return '<button class="wt-table wt-open" type="button" data-act="open-session" data-session="' + esc(s.session_id) +
          '" data-number="' + esc(t.table_number) + '">' +
          '<b>طاولة ' + esc(t.table_number) + '</b><span>مفتوحة من ' + esc(timeOf(s.opened_at)) + '</span>' +
          '<span>' + esc(s.order_count) + ' طلب · ' + esc(L.money(s.total_egp)) + ' ج.م</span></button>';
      }
      return '<button class="wt-table wt-free" type="button" data-act="open-table" data-table="' + esc(t.id) +
        '" data-number="' + esc(t.table_number) + '">' +
        '<b>طاولة ' + esc(t.table_number) + '</b><span>فاضية</span><span>اضغط لفتح الطاولة</span></button>';
    }).join('');
    if (!st.tables.length) cards = '<section class="empty">مفيش طاولات مفعّلة. كلّم صاحب المطعم.</section>';
    var name = st.staff ? esc(st.staff.display_name || '') : '';
    var role = st.staff ? esc(L.ROLE_LABELS[st.staff.role] || '') : '';
    return '<section class="dashhead"><span class="eyebrow">LIVE</span><h1>الطاولات</h1>' +
      '<p>' + name + ' · ' + role + ' · آخر تحديث <span id="updated">--</span></p>' +
      '<button class="switch-guest" type="button" data-act="logout">خروج</button></section>' +
      noticeHtml() +
      '<p class="wt-count">مفتوح: ' + openCount + ' من ' + st.tables.length + '</p>' +
      '<div class="wt-grid">' + cards + '</div>';
  }

  function orderCard(o) {
    var items = (o.order_items || []).map(function (it) {
      return '<li><span>' + esc(it.quantity) + ' × ' + esc(it.item_name_ar) + '</span>' +
        '<small>' + esc(ITEM_LABELS[it.status] || '') + '</small>' +
        (it.kitchen_note ? '<em>' + esc(it.kitchen_note) + '</em>' : '') + '</li>';
    }).join('');
    return '<article class="ticket wt-order"><header><b>' + esc(timeOf(o.placed_at)) + '</b>' +
      '<span class="badge ' + badgeFor(o.status) + '">' + esc(ORDER_LABELS[o.status] || '') + '</span></header>' +
      '<p class="guest-tag">الضيف: <b>' + esc(GL.guestLabel(o)) + '</b></p>' +
      '<ul class="wt-items">' + items + '</ul>' +
      (o.guest_note ? '<p class="muted">ملاحظة: ' + esc(o.guest_note) + '</p>' : '') + '</article>';
  }

  function sessionView() {
    var body;
    if (!st.loaded) body = '<section class="empty">جاري تحميل الحساب...</section>';
    else if (!st.orders.length) body = '<section class="empty">لسه مفيش طلبات على الطاولة دي.</section>';
    else body = st.orders.map(orderCard).join('');
    return '<section class="dashhead"><span class="eyebrow">TABLE</span><h1>طاولة ' + esc(st.tableNumber) + '</h1>' +
      '<p>إجمالي الحساب <b>' + esc(L.money(st.total)) + ' ج.م</b> · ' + st.orders.length + ' طلب</p>' +
      '<button class="switch-guest" type="button" data-act="back">رجوع للطاولات</button></section>' +
      noticeHtml() +
      '<div class="wt-actions"><button class="primary" type="button" data-act="menu">إضافة طلب</button>' +
      '<button class="wt-danger" type="button" data-act="close">إغلاق الحساب بعد الدفع</button></div>' +
      '<div class="wt-orders">' + body + '</div>';
  }

  function menuView() {
    var head = '<section class="dashhead"><span class="eyebrow">ORDER</span><h1>طلب جديد · طاولة ' + esc(st.tableNumber) + '</h1>' +
      '<button class="switch-guest" type="button" data-act="menu-back">رجوع للحساب</button></section>' + noticeHtml();
    if (st.review) return head + reviewHtml();
    return head +
      '<input class="wt-search" id="wsearch" type="search" placeholder="ابحث عن صنف" autocomplete="off" value="' + esc(st.query) + '">' +
      '<nav class="table-filters" id="wchips" aria-label="الأقسام"></nav>' +
      '<div class="wt-list" id="wlist"></div>' +
      '<div id="wbar"></div>';
  }

  function itemRow(item) {
    var qty = L.quantityOf(st.cart, item.id);
    var side = item.available
      ? '<div class="wt-qty"><button type="button" data-act="dec" data-id="' + esc(item.id) + '" aria-label="قلل">−</button>' +
        '<b>' + qty + '</b><button type="button" data-act="inc" data-id="' + esc(item.id) + '" aria-label="زوّد">+</button></div>'
      : '<small class="muted">مش متاح دلوقتي</small>';
    return '<article class="item wt-item' + (item.available ? '' : ' wt-off') + '"><div>' +
      '<b>' + esc(item.name_ar) + '</b>' +
      (item.name_en ? '<small>' + esc(item.name_en) + '</small>' : '') +
      (item.description_ar ? '<small class="muted">' + esc(item.description_ar) + '</small>' : '') +
      '<span class="wt-price">' + esc(L.money(item.price)) + ' ج.م</span></div>' + side + '</article>';
  }

  // Redraws only the chips, the list and the cart bar, so the search box keeps its focus.
  function fillPicker() {
    var chips = document.getElementById('wchips');
    var list = document.getElementById('wlist');
    var bar = document.getElementById('wbar');
    if (!chips || !list || !bar) return;
    var sections = st.menu || [];
    var cats = [{ key: 'all', name_ar: 'الكل' }].concat(sections.map(function (s) { return { key: s.key, name_ar: s.name_ar }; }));
    chips.innerHTML = cats.map(function (c) {
      var on = c.key === st.cat;
      return '<button class="filter-chip' + (on ? ' selected' : '') + '" type="button" data-act="cat" data-key="' + esc(c.key) +
        '" aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(c.name_ar) + '</button>';
    }).join('');
    if (!st.menu) {
      list.innerHTML = '<section class="empty">جاري تحميل المنيو...</section>';
    } else {
      var items = L.filterItems(st.menu, st.query, st.cat);
      list.innerHTML = items.length ? items.map(itemRow).join('') : '<section class="empty">مفيش أصناف بالبحث ده.</section>';
    }
    var count = L.cartCount(st.cart);
    bar.innerHTML = count
      ? '<div class="wt-bar"><span>' + count + ' صنف · ' + esc(L.money(L.cartTotal(st.cart))) + ' ج.م</span>' +
        '<button class="primary" type="button" data-act="review">مراجعة الطلب</button></div>'
      : '<p class="muted wt-hint">اختار الأصناف وكمياتها، وبعدين راجع الطلب.</p>';
  }

  function reviewHtml() {
    var rows = st.cart.map(function (line) {
      return '<article class="ticket wt-line"><header><b>' + esc(line.name_ar) + '</b>' +
        '<span>' + esc(L.money(line.price * line.quantity)) + ' ج.م</span></header>' +
        '<div class="wt-qty"><button type="button" data-act="dec" data-id="' + esc(line.menu_item_id) + '" aria-label="قلل">−</button>' +
        '<b>' + line.quantity + '</b><button type="button" data-act="inc" data-id="' + esc(line.menu_item_id) + '" aria-label="زوّد">+</button></div>' +
        '<label>ملاحظة للمطبخ<input data-note="' + esc(line.menu_item_id) + '" maxlength="300" value="' + esc(line.kitchen_note) +
        '" placeholder="زي: من غير سكر"></label></article>';
    }).join('');
    return '<section class="wt-review"><h2>مراجعة الطلب</h2>' + rows +
      '<label>ملاحظة على الطلب كله<input id="guestNote" maxlength="300" value="' + esc(st.guestNote) + '"></label>' +
      '<p class="wt-total">الإجمالي ' + esc(L.money(L.cartTotal(st.cart))) + ' ج.م</p>' +
      '<div class="wt-actions"><button type="button" data-act="menu-pick">رجوع للأصناف</button>' +
      '<button class="primary" type="button" data-act="send">إرسال الطلب للمطبخ</button></div></section>';
  }

  function render() {
    if (st.denied) { frame(deniedView()); return; }
    var inner;
    if (st.view === 'login') inner = loginView();
    else if (st.view === 'board') inner = boardView();
    else if (st.view === 'session') inner = sessionView();
    else inner = menuView();
    frame(inner);
    if (st.view === 'menu' && !st.review) fillPicker();
  }

  // Switches view. Board and session refresh on a timer; the menu does not (the cart must not jump).
  function show(view, msg, persist) {
    st.view = view;
    flashText = '';
    if (msg) setFlash(msg, persist);
    render();
    if (view === 'board' || view === 'session') poll();
    else stopTimer();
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
        open[s.table_id] = { session_id: s.id, opened_at: s.opened_at, order_count: t.order_count || 0, total_egp: t.total_egp || 0 };
      });
      st.tables = tables;
      st.open = open;
      var u = document.getElementById('updated');
      if (u) u.textContent = timeOf(new Date().toISOString());
      if (st.view === 'board') render();
    });
  }

  function loadSession() {
    var id = st.sessionId;
    if (!id) return Promise.resolve();
    return Promise.all([
      SD.staffGet('/rest/v1/orders?select=id,status,placed_at,guest_note,guests(display_name),order_items(item_name_ar,item_name_en,quantity,status,unit_price_egp,kitchen_note)' +
        '&session_id=eq.' + id + '&status=neq.cancelled&order=placed_at.asc&limit=200'),
      SD.staffGet('/rest/v1/table_session_overview?select=is_open,order_count,total_egp&session_id=eq.' + id)
    ]).then(function (r) {
      if (st.sessionId !== id) return;
      var ov = (r[1] || [])[0];
      if (!ov || !ov.is_open) {
        st.sessionId = null;
        show('board', 'الحساب ده اتقفل من مكان تاني.');
        return;
      }
      st.orders = r[0] || [];
      st.total = Number(ov.total_egp) || 0;
      st.loaded = true;
      if (st.view === 'session') render();
    });
  }

  function loadMenu() {
    return SD.staffGet(MENU_PATH).then(function (rows) {
      st.menu = SD.buildMenuSections(rows);
    });
  }

  // Staff row for the signed-in user. Rejects with 403 when the account is not active staff.
  function verifyStaff() {
    var s = SD.loadSession();
    if (!s || !s.user_id) {
      SD.signOut();
      var e0 = new Error('no session');
      e0.status = 401;
      return Promise.reject(e0);
    }
    return SD.staffGet('/rest/v1/staff_members?select=id,display_name,role&is_active=eq.true&auth_user_id=eq.' +
      encodeURIComponent(s.user_id)).then(function (rows) {
      if (!rows || !rows.length) {
        SD.signOut();
        var e = new Error('not staff');
        e.status = 403;
        throw e;
      }
      return rows[0];
    });
  }

  // ---------- polling ----------

  function poll() {
    stopTimer();
    if (!on) return;
    var job = st.view === 'session' ? loadSession : (st.view === 'board' ? loadBoard : null);
    if (!job) return;
    job().then(function () {
      if (on) later(poll, POLL_MS);
    }, function (err) {
      if (!on) return;
      if (err.status === 401 || err.status === 403) { endSession('انتهت الجلسة. سجّل دخول تاني.'); return; }
      setFlash('مفيش اتصال دلوقتي. هنحاول تاني.');
      later(poll, RETRY_MS);
    });
  }

  function endSession(msg) {
    on = false;
    stopTimer();
    SD.signOut();
    st.staff = null;
    st.denied = false;
    st.sessionId = null;
    st.cart = [];
    st.review = false;
    show('login', msg, true);
  }

  function start(staff) {
    st.staff = staff;
    if (!L.canWait(staff.role)) {
      st.denied = true;
      on = false;
      stopTimer();
      render();
      return;
    }
    st.denied = false;
    on = true;
    show('board');
  }

  // ---------- actions ----------

  function doLogin(form) {
    if (busy) return;
    busy = true;
    setFlash('جاري الدخول...', true);
    var email = L.trimStr(form.querySelector('input[name=email]').value);
    var pass = form.querySelector('input[name=password]').value;
    SD.signIn(email, pass).then(function () {
      var pw = form.querySelector('input[name=password]');
      if (pw) pw.value = '';
      return verifyStaff();
    }).then(function (staff) {
      busy = false;
      start(staff);
    }, function (err) {
      busy = false;
      var pw = form.querySelector('input[name=password]');
      if (pw) pw.value = '';
      if (err.status === 403) setFlash('الحساب ده مش موظف مفعّل. كلّم صاحب المطعم.', true);
      else if (err.status === 400 || err.status === 401) setFlash('الإيميل أو الباسورد غلط.', true);
      else if (err.status === 0) setFlash('مفيش اتصال بالإنترنت دلوقتي. جرب تاني.', true);
      else setFlash('حصلت مشكلة، جرب تاني.', true);
    });
  }

  function openTable(tableId, number) {
    if (busy) return;
    if (!window.confirm('نفتح طاولة ' + number + '؟')) return;
    busy = true;
    SD.staffRpc('staff_open_session', { p_table_id: tableId }).then(function (sid) {
      busy = false;
      enterSession(sid, number);
    }, function (err) {
      busy = false;
      setFlash(L.friendlyError(err));
      if (err.code === 'P0002' || err.status === 401) loadBoard().catch(function () {});
    });
  }

  function enterSession(sid, number) {
    st.sessionId = sid;
    st.tableNumber = number;
    st.orders = [];
    st.total = 0;
    st.loaded = false;
    st.cart = [];
    st.review = false;
    st.guestNote = '';
    show('session');
  }

  function openMenu() {
    st.cart = [];
    st.review = false;
    st.guestNote = '';
    st.query = '';
    st.cat = 'all';
    show('menu');
    loadMenu().then(function () {
      if (st.view === 'menu') render();
    }, function (err) {
      setFlash(L.friendlyError(err));
      if (st.view === 'menu') fillPicker();
    });
  }

  function findItem(id) {
    var found = L.filterItems(st.menu || [], '', 'all').filter(function (i) { return i.id === id; });
    return found[0] || null;
  }

  // Keeps notes typed in the review list before the list is redrawn.
  function captureNotes() {
    if (!st.review) return;
    root.querySelectorAll('[data-note]').forEach(function (input) {
      st.cart = L.setLineNote(st.cart, input.getAttribute('data-note'), input.value);
    });
    var g = document.getElementById('guestNote');
    if (g) st.guestNote = L.trimStr(g.value).slice(0, L.NOTE_MAX);
  }

  function changeLine(id, delta) {
    captureNotes();
    var item = findItem(id);
    if (!item) return;
    st.cart = L.changeQty(st.cart, item, delta);
    if (st.review) {
      if (!st.cart.length) st.review = false;
      render();
    } else {
      fillPicker();
    }
  }

  function sendOrder() {
    if (busy) return;
    captureNotes();
    var lines;
    try {
      lines = L.toRpcItems(st.cart);
    } catch (e) {
      setFlash(L.friendlyError(e));
      return;
    }
    var note = L.trimStr(st.guestNote).slice(0, L.NOTE_MAX) || null;
    busy = true;
    SD.staffRpc('staff_add_order', { p_session_id: st.sessionId, p_items: lines, p_guest_note: note }).then(function () {
      busy = false;
      st.cart = [];
      st.review = false;
      st.guestNote = '';
      show('session', 'اتبعت الطلب للمطبخ.');
    }, function (err) {
      busy = false;
      if (err.code === 'P0002') { show('board', L.friendlyError(err)); return; }
      setFlash(L.friendlyError(err));
    });
  }

  function closeBill() {
    if (busy) return;
    busy = true;
    var id = st.sessionId;
    var table = st.tableNumber;
    SD.staffGet('/rest/v1/table_session_overview?select=is_open,total_egp&session_id=eq.' + id).then(function (rows) {
      busy = false;
      var ov = rows && rows[0];
      if (!ov || !ov.is_open) { show('board', 'الحساب ده اتقفل قبل كده.'); return; }
      var total = L.money(ov.total_egp);
      if (!window.confirm('إجمالي الحساب ' + total + ' ج.م.\n\nالعميل دفع؟ نقفل الحساب والطاولة؟')) return;
      busy = true;
      SD.staffRpc('staff_close_session', { p_session_id: id }).then(function () {
        busy = false;
        show('board', 'اتقفلت طاولة ' + table + '. الإجمالي ' + total + ' ج.م.');
      }, function (err) {
        busy = false;
        if (err.code === 'P0002') { show('board', L.friendlyError(err)); return; }
        setFlash(L.friendlyError(err));
      });
    }, function (err) {
      busy = false;
      setFlash(L.friendlyError(err));
    });
  }

  function logout() {
    on = false;
    stopTimer();
    SD.signOut();
    st.staff = null;
    st.denied = false;
    st.sessionId = null;
    st.cart = [];
    st.review = false;
    show('login');
  }

  // ---------- events (delegated, so redrawing never loses the handlers) ----------

  root.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
    if (!b || !root.contains(b)) return;
    var act = b.getAttribute('data-act');
    if (act === 'logout') return logout();
    if (act === 'open-table') return openTable(b.getAttribute('data-table'), b.getAttribute('data-number'));
    if (act === 'open-session') return enterSession(b.getAttribute('data-session'), b.getAttribute('data-number'));
    if (act === 'back') return show('board');
    if (act === 'menu') return openMenu();
    if (act === 'menu-back') return show('session');
    if (act === 'cat') { st.cat = b.getAttribute('data-key') || 'all'; return fillPicker(); }
    if (act === 'inc') return changeLine(b.getAttribute('data-id'), 1);
    if (act === 'dec') return changeLine(b.getAttribute('data-id'), -1);
    if (act === 'review') {
      if (!st.cart.length) { setFlash('اختار صنف الأول.'); return; }
      st.review = true;
      return render();
    }
    if (act === 'menu-pick') { captureNotes(); st.review = false; return render(); }
    if (act === 'send') return sendOrder();
    if (act === 'close') return closeBill();
  });

  root.addEventListener('input', function (e) {
    if (e.target && e.target.id === 'wsearch') {
      st.query = e.target.value;
      fillPicker();
    }
  });

  root.addEventListener('submit', function (e) {
    if (e.target && e.target.id === 'login') {
      e.preventDefault();
      doLogin(e.target);
    }
  });

  // ---------- start ----------

  function init() {
    var mode = SD.mode();
    if (mode === 'error') { errorView(); return; }
    if (mode !== 'db') { fallbackView(); return; }
    if (!SD.loadSession()) { show('login'); return; }
    verifyStaff().then(start, function (err) {
      if (err.status === 401 || err.status === 403) {
        SD.signOut();
        show('login', err.status === 403 ? 'الحساب ده مش موظف مفعّل. كلّم صاحب المطعم.' : 'انتهت الجلسة. سجّل دخول تاني.', true);
        return;
      }
      show('login', 'مفيش اتصال دلوقتي. سجّل دخول تاني بعد شوية.', true);
    });
  }

  init();
}());
