// SKYOWN database screens for index.html (guest) and kitchen.html (staff).
// Runs only when assets/supabase-client.js reports mode 'db' (or 'error' to show a setup message).
// In 'fallback' mode assets/app.js keeps the local test screens instead.
(function () {
  'use strict';

  var SD = window.SkyownDb;
  var GL = window.SkyownGuestLabel;
  var root = document.getElementById('root');
  if (!SD || !GL || !root) return;

  var isKitchen = location.pathname.toLowerCase().endsWith('kitchen.html');
  var GUEST_KEY = 'skyown-db-guest-v1';
  var MENU_PATH = '/rest/v1/menu_categories?select=source_key,name_ar,name_en,sort_order,' +
    'menu_items(id,name_ar,name_en,price_egp,subheading,description_ar,sort_order,is_available)' +
    '&is_active=eq.true&menu_items.is_available=eq.true&order=sort_order.asc&menu_items.order=sort_order.asc';
  var UNAVAILABLE_MSG = 'الصنف ده مش متاح دلوقتي. اتشال من السلة. راجع طلبك وابعته تاني.';
  var ORDERS_PATH = '/rest/v1/orders?select=id,status,placed_at,guest_note,session_id,' +
    'guests(display_name),table_sessions!inner(closed_at,dining_tables(table_number)),' +
    'order_items(id,item_name_ar,item_name_en,quantity,status,kitchen_note)' +
    '&table_sessions.closed_at=is.null&status=neq.cancelled&order=placed_at.asc&limit=200';
  var ORDER_LABELS = { 'new': 'وصل للمطبخ', accepted: 'استلمه المطبخ', preparing: 'قيد التحضير', ready: 'جاهز للتقديم', served: 'تم التقديم', cancelled: 'ملغي' };
  var ITEM_LABELS = { 'new': 'وصل', preparing: 'قيد التحضير', ready: 'جاهز', served: 'تم التقديم', cancelled: 'ملغي' };
  var NEXT_LABELS = { preparing: 'بدأ التحضير', ready: 'جاهز', served: 'تم التقديم' };
  var ROLE_LABELS = { owner: 'صاحب المطعم', manager: 'مدير', kitchen: 'المطبخ', floor: 'الصالة' };

  var timer = null;
  var busy = false;        // customer actions (join, send)
  var kitBusy = false;     // kitchen status changes
  var kitOn = false;
  var st = null;           // customer state
  var kitStaff = null;
  var kitOrders = [];
  var kitError = false;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function money(n) { return String(Math.round(Number(n) * 100) / 100); }
  function timeOf(iso) {
    try { return new Date(iso).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; }
  }
  function one(x) { return Array.isArray(x) ? x[0] : x; }
  function trim(s) { return String(s || '').replace(/^\s+|\s+$/g, ''); }

  function frame(inner, headExtra) {
    root.innerHTML = '<main class="app"><header class="top"><img src="assets/brand.png" alt="SKYOWN">' +
      '<div><b>SKYOWN</b><small>كافيه ومطعم ونادي فروسية</small></div>' + (headExtra || '') + '</header>' + inner + '</main>';
  }
  function notice(text) {
    var el = document.getElementById('notice');
    if (el) {
      el.textContent = text || '';
      el.hidden = !text;
    }
    if (window.SkyownCartUI) SkyownCartUI.status(text || '');
  }
  function stopTimer() { if (timer) { clearTimeout(timer); timer = null; } }
  function later(fn, ms) { stopTimer(); timer = setTimeout(fn, ms); }
  function badgeFor(status) {
    if (status === 'new') return 'new';
    if (status === 'ready') return 'ready';
    if (status === 'served' || status === 'cancelled') return 'done';
    return 'live';
  }

  function errorScreen() {
    frame('<section class="welcome"><h1>الربط بقاعدة البيانات فيه مشكلة</h1>' +
      '<p>إعدادات الربط ناقصة أو غلط (الرابط أو المفتاح). كلّم اللي جهز الموقع يراجع ملف الإعدادات.</p>' +
      '<p>ملاحظة: مفتاح service_role ممنوع يتحط في الموقع أبدًا.</p></section>');
  }

  // ---------- customer (index.html) ----------

  function loadGuest() {
    try { return JSON.parse(sessionStorage.getItem(GUEST_KEY) || 'null'); } catch (e) { return null; }
  }
  function saveGuest(g) {
    try { sessionStorage.setItem(GUEST_KEY, JSON.stringify(g)); } catch (e) { /* storage off */ }
  }
  function clearGuest() {
    try { sessionStorage.removeItem(GUEST_KEY); } catch (e) { /* storage off */ }
  }

  function joinMessage(err) {
    if (err.code === 'P0002') return 'الطاولة دي مش موجودة أو مش مفعّلة. امسح الكود اللي على الطاولة تاني.';
    if (err.code === 'P0001') return 'كل الطاولات مشغولة دلوقتي. استنى شوية أو كلّم الكاشير.';
    if (err.code === '22023') return 'الاسم لازم يكون من حرف لحد 60 حرف.';
    if (err.status === 0) return 'مفيش اتصال بالإنترنت دلوقتي. جرب تاني.';
    return 'حصلت مشكلة، جرب تاني.';
  }

  function joinScreen(qr, msg) {
    stopTimer();
    st = null;
    if (window.SkyownCartUI) SkyownCartUI.unmount();
    frame('<section class="welcome"><span class="eyebrow">SKY TOWN · DIGITAL MENU</span>' +
      '<h1>أهلاً بيكم في Sky Town</h1><p>اكتب اسمك عشان نعرف مين طلب إيه.</p>' +
      '<form id="join"><label>اسمك<input name="name" required maxlength="60" autocomplete="given-name" placeholder="مثال: مريم"></label>' +
      '<button class="primary">الدخول للمنيو</button></form>' +
      '<p class="warning" id="notice" role="status"' + (msg ? '' : ' hidden') + '>' + esc(msg || '') + '</p></section>');
    var form = root.querySelector('#join');
    form.onsubmit = function (e) {
      e.preventDefault();
      if (busy) return;
      var name = trim(form.querySelector('input[name=name]').value);
      if (!name) { notice('اكتب اسمك الأول.'); return; }
      busy = true;
      notice('');
      SD.rpcAnon('guest_join_table', { p_qr_token: qr, p_display_name: name }).then(function (r) {
        busy = false;
        var g = { qr: qr, guestId: r.guest_id, sessionId: r.session_id, tableNumber: r.table_number, name: name, cart: [] };
        saveGuest(g);
        customerStart(qr, g);
      }, function (err) {
        busy = false;
        notice(joinMessage(err));
      });
    };
  }

  function customerStart(qr, g) {
    stopTimer();
    st = { qr: qr, g: g, menu: null, orders: null, orderError: false };
    drawCustomer();
    loadMenu().then(function () {
      var removed = dropUnavailableLines();
      drawCustomer();
      if (removed) notice(UNAVAILABLE_MSG);
    }, function () {
      drawCustomer();
      notice('مش قادرين نحمّل المنيو دلوقتي. جرب تاني بعد شوية.');
    }).then(pollOrders);
  }

  function loadMenu() {
    return SD.selectAnon(MENU_PATH).then(function (rows) {
      st.menu = SD.availableSections(SD.buildMenuSections(rows));
      return st.menu;
    });
  }

  // Removes cart lines whose item is no longer on the (available) menu. Returns how many were removed.
  function dropUnavailableLines() {
    if (!st || !st.menu) return 0;
    var before = st.g.cart.length;
    st.g.cart = st.g.cart.filter(function (line) { return !!findItem(line.menu_item_id); });
    var removed = before - st.g.cart.length;
    if (removed) saveGuest(st.g);
    return removed;
  }

  function findItem(id) {
    if (!st || !st.menu) return null;
    for (var i = 0; i < st.menu.length; i++) {
      var items = st.menu[i].items;
      for (var j = 0; j < items.length; j++) {
        if (items[j].id === id) return items[j];
      }
    }
    return null;
  }

  function drawCustomer() {
    var g = st.g;
    var body = '';
    if (st.menu) {
      body = st.menu.map(function (sec, si) {
        return '<section class="category" id="s-' + si + '"><h2>' + esc(sec.name_ar) + ' <small>' + esc(sec.name_en) + '</small></h2>' +
          sec.items.map(function (item) {
            return '<article class="item"><div><b>' + esc(item.name_ar) + '</b><small>' + esc(item.name_en) + '</small>' +
              (item.subheading ? '<small>' + esc(item.subheading) + '</small>' : '') +
              (item.description_ar ? '<small>' + esc(item.description_ar) + '</small>' : '') +
              '</div><strong>' + money(item.price) + ' ج.م</strong>' +
              '<button class="add" type="button" data-act="add" data-id="' + esc(item.id) + '">+</button>' +
              '</article>';
          }).join('') + '</section>';
      }).join('');
    } else {
      body = '<p class="muted">جاري تحميل المنيو...</p>';
    }
    frame('<div class="greeting"><span>طاولة ' + esc(g.tableNumber) + ' · ' + esc(g.name) + '</span>' +
      '<b>ضيف ' + esc(g.name) + '</b><button class="switch-guest" type="button" data-act="leave">دخول باسم آخر</button></div>' +
      '<section id="sentOrders" class="sent-orders" aria-live="polite"></section>' +
      '<div class="menu">' + body + '</div>' +
      '<p class="warning" id="notice" role="status" hidden></p>' +
      '<aside class="cartbar"><p id="cartHint" class="cart-hint" role="status" aria-live="polite" hidden></p>' +
      '<button class="switch-guest" type="button" data-act="clear">امسح السلة</button>' +
      '<button class="primary" type="button" data-act="send">إرسال الطلب للمطبخ</button></aside>');
    renderOrders();
    mountCart();
  }

  // Floating cart button and sheet (assets/cart-ui.js). Prices here are estimates; the server prices the order.
  function mountCart() {
    if (!window.SkyownCartUI || !st) return;
    SkyownCartUI.mount({
      lines: function () {
        return ((st && st.g.cart) || []).map(function (line) {
          return { id: line.menu_item_id, name: line.name, price: line.price, qty: line.quantity };
        });
      },
      sent: function () {
        return SkyownCartLogic.sentTotal(((st && st.orders) || []).map(function (o) {
          return { status: o.status, total: o.total_egp };
        }));
      },
      // null until the first list of orders has loaded (or a send was just confirmed), so no wrong notice is shown.
      sentCount: function () {
        if (!st) return null;
        if (!st.orders) return st.sentOnce ? 1 : null;
        return Math.max(st.orders.length, st.sentOnce ? 1 : 0);
      },
      visible: function () { return !!st; },
      anchor: function () { return document.querySelector('.cartbar'); },
      step: function (id, delta) {
        if (!st) return;
        var cart = st.g.cart, line = null;
        for (var i = 0; i < cart.length; i++) { if (cart[i].menu_item_id === id) line = cart[i]; }
        if (!line) return;
        var r = SkyownCartLogic.stepQty(line.quantity, delta, 20);
        if (r.capped) { notice('أقصى كمية للصنف الواحد 20.'); return; }
        if (r.remove) st.g.cart = cart.filter(function (l) { return l.menu_item_id !== id; });
        else line.quantity = r.qty;
        saveGuest(st.g);
        notice('');
        paintCart();
      },
      remove: function (id) {
        if (!st) return;
        st.g.cart = st.g.cart.filter(function (l) { return l.menu_item_id !== id; });
        saveGuest(st.g);
        notice('');
        paintCart();
      },
      send: function (note) { sendOrder(note); },
      note: 'الأسعار هنا تقديرية. السيرفر هو اللي بيحسب السعر النهائي، والإجمالي المؤكد بيظهر بعد الإرسال.'
    });
  }

  function paintCart() {
    if (window.SkyownCartUI) SkyownCartUI.refresh();
  }

  function addToCart(id) {
    var item = findItem(id);
    if (!item) { notice('الصنف ده مش متاح دلوقتي.'); return; }
    var cart = st.g.cart;
    var line = null;
    for (var i = 0; i < cart.length; i++) { if (cart[i].menu_item_id === id) line = cart[i]; }
    if (line) {
      if (line.quantity >= 20) { notice('أقصى كمية للصنف الواحد 20.'); return; }
      line.quantity++;
    } else {
      cart.push({ menu_item_id: id, name: item.name_ar, price: item.price, quantity: 1 });
    }
    saveGuest(st.g);
    notice('');
    paintCart();
  }

  function endGuest(qr, msg) {
    clearGuest();
    joinScreen(qr, msg);
  }

  function placeMessage(err) {
    if (err.code === 'P0001') return UNAVAILABLE_MSG;
    if (err.status === 0) return 'مفيش اتصال بالإنترنت. السلة لسه موجودة، جرب تاني.';
    if (err.code === '22023') return 'في خطأ في السلة. امسحها وجرب تاني.';
    if (err.code === '22001') return 'الملاحظة طويلة شوية. اختصرها وجرب تاني.';
    return 'حصلت مشكلة وطلبك متبعتش. جرب تاني.';
  }

  // note: the text the guest wrote in the confirmation step (may be empty).
  // The note is sent only with the order; if the order fails, the cart UI keeps the note in its box.
  function sendOrder(note) {
    if (busy) return;
    var cleanNote = SkyownCartLogic.normalizeNote(note);
    var lines;
    try {
      lines = SD.buildOrderLines(st.g.cart);
    } catch (e) {
      failNow('في خطأ في السلة. امسحها وجرب تاني.');
      return;
    }
    if (!lines.length) {
      failNow('ضيف صنف للسلة الأول.');
      return;
    }
    busy = true;
    notice('جاري التأكد من المنيو...');
    var qr = st.qr;
    // Refresh the menu first, so an item that was switched off is removed from the cart before anything is sent.
    // If the refresh itself fails, the order still goes; the server refuses unavailable items anyway.
    loadMenu().then(function () { return dropUnavailableLines(); }, function () { return -1; }).then(function (removed) {
      if (!st) { busy = false; return; }
      if (removed > 0) {
        busy = false;
        drawCustomer();
        failNow(UNAVAILABLE_MSG);
        return;
      }
      try {
        lines = SD.buildOrderLines(st.g.cart);
      } catch (e) {
        busy = false;
        failNow('في خطأ في السلة. امسحها وجرب تاني.');
        return;
      }
      if (!lines.length) {
        busy = false;
        failNow('ضيف صنف للسلة الأول.');
        return;
      }
      notice('جاري إرسال الطلب...');
      submitOrder(qr, lines, cleanNote);
    });
  }

  function failNow(text) {
    notice(text);
    if (window.SkyownCartUI) SkyownCartUI.failed(text);
  }

  function submitOrder(qr, lines, cleanNote) {
    SD.rpcAnon('guest_place_order', {
      p_qr_token: qr,
      p_guest_id: st.g.guestId,
      p_items: lines,
      p_guest_note: cleanNote || null
    }).then(function (orderId) {
      busy = false;
      // The order is in. Clear the note and the sheet first, so nothing is left behind even if the page moved on.
      if (window.SkyownCartUI) SkyownCartUI.sent();
      if (!st) return;
      st.pendingOrderId = typeof orderId === 'string' ? orderId : null;
      st.sentOnce = true;
      st.g.cart = [];
      saveGuest(st.g);
      drawCustomer();
      notice('طلبك وصل للمطبخ.');
      pollOrders();
    }, function (err) {
      busy = false;
      var keep = cleanNote ? ' ملاحظتك لسه مكتوبة هنا.' : '';
      // The same full text goes to the sheet and to the bottom notice, so the sheet does not get a shorter version.
      var failText = placeMessage(err) + (err.code === '22001' ? '' : keep);
      if (window.SkyownCartUI) SkyownCartUI.failed(failText);
      if (!st) return;
      if (err.code === '42501' || err.code === 'P0002') {
        endGuest(qr, 'الجلسة دي خلصت أو إنت مش على الطاولة دي. امسح كود الطاولة تاني عشان تبدأ طلب جديد.');
        return;
      }
      if (err.code === 'P0001') {
        // The menu changed while the guest was ordering: refresh it and take the switched-off items out of the cart.
        loadMenu().then(function () {
          dropUnavailableLines();
          drawCustomer();
          notice(UNAVAILABLE_MSG);
        }, function () {
          notice('مش قادرين نحدّث المنيو دلوقتي.');
        });
        return;
      }
      notice(failText);
    });
  }

  function renderOrders() {
    var box = document.getElementById('sentOrders');
    if (!box || !st) return;
    var orders = st.orders || [];
    var cards = orders.map(function (o) {
      var items = o.items || [];
      return '<article class="sent-order"><header><div><b>الطالب: ' + esc(GL.guestLabel(o)) + '</b><small>' + timeOf(o.placed_at) + '</small></div>' +
        '<span class="badge ' + badgeFor(o.status) + '">' + esc(ORDER_LABELS[o.status] || o.status) + '</span></header><ul>' +
        items.map(function (it) {
          return '<li><span>' + it.quantity + ' × ' + esc(it.name_ar) + '</span><b>' + esc(ITEM_LABELS[it.status] || it.status) + '</b></li>';
        }).join('') + '</ul>' + (o.guest_note ? '<p class="sent-order-note">ملاحظتك: ' + esc(o.guest_note) + '</p>' : '') + '<footer><span>إجمالي الطلب</span><b>' + money(o.total_egp) + ' ج.م</b></footer></article>';
    }).join('');
    box.innerHTML = '<header class="sent-orders-head"><h2>طلبات الجلسة الحالية</h2><span>' + orders.length + ' طلب</span></header>' +
      (st.orderError ? '<p class="warning">مش قادرين نحدّث حالة الطلبات دلوقتي. هنحاول تاني.</p>' : '') +
      (cards ? '<div class="sent-orders-list">' + cards + '</div>' : '<p class="sent-orders-empty">لسه مفيش طلبات مرسلة في الجلسة دي.</p>');
    if (window.SkyownCartUI) SkyownCartUI.refresh();
  }

  function pollOrders() {
    stopTimer();
    if (!st) return;
    var qr = st.qr;
    SD.rpcAnon('guest_table_orders', { p_qr_token: qr, p_guest_id: st.g.guestId }).then(function (rows) {
      if (!st) return;
      st.orders = rows || [];
      st.orderError = false;
      if (st.pendingOrderId) {
        var confirmed = st.orders.filter(function (o) { return String(o.order_id) === String(st.pendingOrderId); })[0];
        if (confirmed) {
          st.pendingOrderId = null;
          notice('الإجمالي المؤكد من السيرفر للطلب ده: ' + money(confirmed.total_egp) + ' ج.م.');
        }
      }
      renderOrders();
      later(pollOrders, 5000);
    }, function (err) {
      if (!st) return;
      if (err.code === '42501' || err.code === 'P0002') {
        endGuest(qr, 'الحساب اتقفل أو الجلسة خلصت. امسح كود الطاولة تاني عشان تبدأ طلب جديد.');
        return;
      }
      st.orderError = true;
      renderOrders();
      later(pollOrders, 8000);
    });
  }

  function customerPage() {
    var qr = trim(new URLSearchParams(location.search).get('qr'));
    if (qr.length < 16 || qr.length > 96) {
      frame('<section class="welcome"><span class="eyebrow">SKY TOWN · DIGITAL MENU</span>' +
        '<h1>امسح كود الطاولة</h1><p>افتح المنيو من الكود اللي على طاولتك عشان نعرف رقمها.</p></section>');
      return;
    }
    var g = loadGuest();
    if (g && g.qr === qr && g.guestId) {
      customerStart(qr, g);
    } else {
      joinScreen(qr, '');
    }
  }

  // ---------- kitchen (kitchen.html) ----------

  function loginScreen(msg) {
    kitOn = false;
    stopTimer();
    frame('<section class="welcome"><span class="eyebrow">KITCHEN</span><h1>دخول المطبخ</h1>' +
      '<p>سجّل بالإيميل والباسورد بتوع الموظف اللي صاحب المطعم عمله.</p>' +
      '<form id="login"><label>الإيميل<input name="email" type="email" required autocomplete="username"></label>' +
      '<label>الباسورد<input name="password" type="password" required autocomplete="current-password"></label>' +
      '<button class="primary">دخول</button></form>' +
      '<p class="warning" id="notice" role="status"' + (msg ? '' : ' hidden') + '>' + esc(msg || '') + '</p></section>');
    var form = root.querySelector('#login');
    form.onsubmit = function (e) {
      e.preventDefault();
      if (kitBusy) return;
      var email = trim(form.querySelector('input[name=email]').value);
      var pass = form.querySelector('input[name=password]').value;
      kitBusy = true;
      notice('جاري الدخول...');
      SD.signIn(email, pass).then(function () {
        form.querySelector('input[name=password]').value = '';
        return verifyStaff();
      }).then(function (staff) {
        kitBusy = false;
        dashboard(staff);
      }, function (err) {
        kitBusy = false;
        form.querySelector('input[name=password]').value = '';
        if (err.status === 403) notice('الحساب ده مش موظف مفعّل. كلّم صاحب المطعم.');
        else if (err.status === 400 || err.status === 401) notice('الإيميل أو الباسورد غلط.');
        else if (err.status === 0) notice('مفيش اتصال بالإنترنت دلوقتي. جرب تاني.');
        else notice('حصلت مشكلة، جرب تاني.');
      });
    };
  }

  function verifyStaff() {
    var s = SD.loadSession();
    if (!s || !s.user_id) {
      SD.signOut();
      var e0 = new Error('no session');
      e0.status = 401;
      return Promise.reject(e0);
    }
    return SD.staffGet('/rest/v1/staff_members?select=display_name,role&is_active=eq.true&auth_user_id=eq.' +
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

  function kitchenStart() {
    if (!SD.loadSession()) { loginScreen(''); return; }
    verifyStaff().then(dashboard, function (err) {
      if (err.status === 401 || err.status === 403) {
        SD.signOut();
        loginScreen(err.status === 403 ? 'الحساب ده مش موظف مفعّل. كلّم صاحب المطعم.' : 'انتهت الجلسة. سجّل دخول تاني.');
        return;
      }
      loginScreen('مفيش اتصال دلوقتي. سجّل دخول تاني بعد شوية.');
    });
  }

  function dashboard(staff) {
    kitStaff = staff;
    kitOn = true;
    frame('<section class="dashhead"><span class="eyebrow">LIVE SERVICE</span><h1>شاشة المطبخ</h1>' +
      '<p>' + esc(staff.display_name || '') + ' · ' + esc(ROLE_LABELS[staff.role] || '') + ' · آخر تحديث <span id="updated">--</span></p>' +
      '<button class="switch-guest" type="button" data-act="logout">خروج</button></section>' +
      '<p class="warning" id="notice" role="status" hidden></p>' +
      '<div class="tickets" id="tickets"><section class="empty">جاري تحميل الطلبات...</section></div>');
    kitchenPoll();
  }

  function kitchenPoll() {
    stopTimer();
    if (!kitOn) return;
    SD.staffGet(ORDERS_PATH).then(function (rows) {
      if (!kitOn) return;
      kitOrders = rows || [];
      kitError = false;
      renderTickets();
      later(kitchenPoll, 4000);
    }, function (err) {
      if (!kitOn) return;
      if (err.status === 401 || err.status === 403) {
        SD.signOut();
        loginScreen('انتهت الجلسة. سجّل دخول تاني.');
        return;
      }
      kitError = true;
      renderTickets();
      later(kitchenPoll, 6000);
    });
  }

  function renderTickets() {
    var box = document.getElementById('tickets');
    if (!box) return;
    var groups = {}, keys = [], i;
    for (i = 0; i < kitOrders.length; i++) {
      var o = kitOrders[i];
      if (o.status === 'served' || o.status === 'cancelled') continue;
      var sid = o.session_id;
      if (!groups[sid]) {
        var ts = one(o.table_sessions) || {};
        var dt = one(ts.dining_tables) || {};
        groups[sid] = { table: String(dt.table_number || '?'), orders: [] };
        keys.push(sid);
      }
      groups[sid].orders.push(o);
    }
    keys.sort(function (a, b) {
      var ta = groups[a].table, tb = groups[b].table, na = Number(ta), nb = Number(tb);
      return isFinite(na) && isFinite(nb) ? na - nb : ta.localeCompare(tb);
    });
    var html = keys.map(function (sid) {
      var group = groups[sid];
      return '<section class="ticket"><header><div><span class="eyebrow">TABLE</span><h2>طاولة ' + esc(group.table) + '</h2></div>' +
        '<b class="badge live">مفتوحة</b></header>' + group.orders.map(orderHtml).join('') + '</section>';
    }).join('');
    box.innerHTML = html || '<section class="empty">مفيش طلبات مفتوحة دلوقتي. الطلبات الجديدة هتظهر هنا.</section>';
    var upd = document.getElementById('updated');
    if (upd) upd.textContent = kitError ? 'مش قادرين نحدّث دلوقتي' : timeOf(new Date().toISOString());
  }

  function orderHtml(o) {
    var items = o.order_items || [];
    return '<div class="order"><h3>' + esc(GL.guestLabel(o)) + ' <small>· ' + timeOf(o.placed_at) + '</small>' +
      '<span class="badge ' + badgeFor(o.status) + '">' + esc(ORDER_LABELS[o.status] || o.status) + '</span></h3>' +
      (o.guest_note ? '<p class="muted">ملاحظة: ' + esc(o.guest_note) + '</p>' : '') +
      '<ul>' + items.map(function (it) {
        var next = SD.nextItemStatus(it.status);
        return '<li><span>' + it.quantity + ' × ' + esc(it.item_name_ar) +
          (it.kitchen_note ? ' <small>(' + esc(it.kitchen_note) + ')</small>' : '') + '</span>' +
          '<small>' + esc(ITEM_LABELS[it.status] || it.status) + '</small>' +
          (next ? '<button type="button" data-act="advance" data-order="' + esc(o.id) + '" data-item="' + esc(it.id) +
            '" data-next="' + next + '">' + esc(NEXT_LABELS[next]) + '</button>' : '') + '</li>';
      }).join('') + '</ul></div>';
  }

  function findOrder(id) {
    for (var i = 0; i < kitOrders.length; i++) { if (kitOrders[i].id === id) return kitOrders[i]; }
    return null;
  }

  function advanceItem(orderId, itemId, next) {
    if (kitBusy) return;
    kitBusy = true;
    notice('');
    var now = new Date().toISOString();
    var order = findOrder(orderId);
    SD.staffPatch('order_items', 'id=eq.' + encodeURIComponent(itemId), { status: next, updated_at: now }).then(function () {
      if (!order) return null;
      var statuses = (order.order_items || []).map(function (it) { return it.id === itemId ? next : it.status; });
      var newStatus = SD.orderStatusFrom(statuses);
      if (newStatus !== order.status) {
        return SD.staffPatch('orders', 'id=eq.' + encodeURIComponent(orderId), { status: newStatus, updated_at: now });
      }
      return null;
    }).then(function () {
      kitBusy = false;
      kitchenPoll();
    }, function (err) {
      kitBusy = false;
      if (err.status === 401) {
        SD.signOut();
        loginScreen('انتهت الجلسة. سجّل دخول تاني.');
        return;
      }
      if (err.status === 403) notice('مش مسموح تعدّل الطلب ده. اتأكد إن حسابك موظف مفعّل.');
      else if (err.status === 0) notice('مفيش اتصال، جرب تاني.');
      else notice('مقدرناش نحدّث الحالة، جرب تاني.');
      kitchenPoll();
    });
  }

  // ---------- one click handler for the whole page ----------

  function onClick(e) {
    var el = e.target;
    while (el && el !== root && !(el.getAttribute && el.getAttribute('data-act'))) el = el.parentNode;
    if (!el || el === root) return;
    var act = el.getAttribute('data-act');
    if (act === 'add' && st) addToCart(el.getAttribute('data-id'));
    else if (act === 'send' && st) { if (window.SkyownCartUI) SkyownCartUI.startSend(); else sendOrder(''); }
    else if (act === 'clear' && st) { st.g.cart = []; saveGuest(st.g); notice(''); paintCart(); }
    else if (act === 'leave' && st) { var qr = st.qr; clearGuest(); joinScreen(qr, ''); }
    else if (act === 'advance') advanceItem(el.getAttribute('data-order'), el.getAttribute('data-item'), el.getAttribute('data-next'));
    else if (act === 'logout') { SD.signOut(); kitOn = false; stopTimer(); loginScreen('تم تسجيل الخروج.'); }
  }

  function init() {
    var mode = SD.mode();
    if (mode === 'fallback') return;
    root.addEventListener('click', onClick);
    if (mode === 'error') { errorScreen(); return; }
    if (isKitchen) kitchenStart();
    else customerPage();
  }

  init();
})();
