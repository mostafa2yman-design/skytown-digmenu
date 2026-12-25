(function () {
  'use strict';

  // With the database connected, assets/manager-db.js draws the board instead.
  if (window.SkyownDb && window.SkyownDb.mode() === 'db') return;

  var root = document.getElementById('managerRoot');
  var ORDER_KEY = 'skyown-orders-v1';
  var CONFIG_KEY = 'skyown-floor-config-v1';
  var SHIFT_KEY = 'skyown-shifts-v1';
  var managerFilter = 'open';

  function esc(value) {
    return String(value).replace(/[&<>"']/g, function (char) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char];
    });
  }

  function read(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key) || 'null') || fallback; }
    catch (error) { return fallback; }
  }

  function orders() { return read(ORDER_KEY, []); }

  function render() {
    var config = read(CONFIG_KEY, {});
    var allOrders = orders();
    var groups = {}, sessions = {};
    allOrders.forEach(function (order) {
      var number = String(order.table), sessionId = order.sessionId || 'legacy-' + number;
      (groups[number] || (groups[number] = [])).push(order);
      var sessionKey = number + '|' + sessionId;
      if (!sessions[sessionKey]) sessions[sessionKey] = { table: number, id: sessionId, orders: [] };
      sessions[sessionKey].orders.push(order);
    });

    var activeTables = Object.keys(groups).filter(function (number) {
      return groups[number].some(function (order) { return order.status !== 'closed'; });
    });
    var registered = Number(config.tables) || 0;
    var limit = Number(config.limit) || 0;
    var tableNumbers = [];
    for (var number = 1; number <= registered; number++) {
      tableNumbers.push(String(number).padStart(2, '0'));
    }
    Object.keys(groups).forEach(function (number) {
      if (tableNumbers.indexOf(number) === -1) tableNumbers.push(number);
    });
    tableNumbers.sort(function (a, b) {
      var na = Number(a), nb = Number(b);
      return Number.isFinite(na) && Number.isFinite(nb) ? na - nb : a.localeCompare(b);
    });

    var sessionKeys = Object.keys(sessions);
    var openSessions = sessionKeys.filter(function (sessionKey) {
      return sessions[sessionKey].orders.some(function (order) { return order.status !== 'closed'; });
    });
    var closedSessions = sessionKeys.filter(function (sessionKey) {
      return sessions[sessionKey].orders.every(function (order) { return order.status === 'closed'; });
    });
    var emptyTables = tableNumbers.filter(function (number) { return !groups[number]; });
    var allCards = sessionKeys.map(function (sessionKey) { return { key: sessionKey, session: sessions[sessionKey] }; })
      .concat(emptyTables.map(function (number) { return { key: 'empty|' + number, table: number, empty: true }; }));
    var shownCards = managerFilter === 'open' ? allCards.filter(function (card) { return !card.empty && openSessions.indexOf(card.key) !== -1; }) :
      managerFilter === 'closed' ? allCards.filter(function (card) { return card.empty || closedSessions.indexOf(card.key) !== -1; }) : allCards;
    var pendingItems = allOrders.filter(function (order) {
      return ['new', 'accepted', 'preparing', 'ready'].indexOf(order.status) !== -1;
    }).reduce(function (sum, order) {
      return sum + order.items.reduce(function (itemSum, item) { return itemSum + item.qty; }, 0);
    }, 0);

    var cards = shownCards.map(function (card) {
      var number = card.empty ? card.table : card.session.table;
      var sessionOrders = card.empty ? [] : card.session.orders;
      var isClosed = !card.empty && sessionOrders.every(function (order) { return order.status === 'closed'; });
      var hasNew = sessionOrders.some(function (order) { return order.status === 'new'; });
      var hasReady = sessionOrders.some(function (order) { return order.status === 'ready'; });
      var state = card.empty ? 'فاضية' : isClosed ? 'الجلسة مقفولة · محفوظة' : hasNew ? 'فيه طلبات لسه ما طلعت' :
        hasReady ? 'طلبات جاهزة للتقديم' : 'الطلبات اتقدمت';
      var stateClass = card.empty || isClosed ? 'done' : hasNew ? 'new' : hasReady ? 'ready' : 'live';
      var details = sessionOrders.map(function (order) {
        var label = { new: 'لسه ما طلعش', accepted: 'مقبول', preparing: 'قيد التحضير',
          ready: 'جاهز من المطبخ', served: 'اتقدم' }[order.status] || order.status;
        var badgeClass = order.status === 'new' ? 'new' : order.status === 'ready' ? 'ready' : 'live';
        return '<div class="floor-order"><b>' + esc(order.guest) + '</b>' +
          '<span class="badge ' + badgeClass + '">' + label + '</span><ul>' +
          order.items.map(function (item) {
            return '<li>' + item.qty + ' × ' + esc(item.name) + '</li>';
          }).join('') + '</ul></div>';
      }).join('');
      var total = sessionOrders.reduce(function (sum, order) {
        return sum + order.items.reduce(function (orderSum, item) { return orderSum + item.qty * item.price; }, 0);
      }, 0);
      return '<article class="floor-table"><header><h2>طاولة ' + esc(number) + '</h2>' +
        '<span class="badge ' + stateClass + '">' + state + '</span></header>' +
        (!card.empty ? '<p class="muted">جلسة ' + new Date(sessionOrders[0].created).toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' }) + ' · ' + sessionOrders.length + ' طلبات · الإجمالي ' + total + ' ج.م</p>' : '') +
        (details || '<p class="muted">لا توجد طلبات مسجلة</p>') + '</article>';
    }).join('');

    var shifts = read(SHIFT_KEY, []).slice().reverse().slice(0, 8).map(function (shift) {
      return '<article class="shift-entry"><b>' + esc(shift.from) + ' ← ' + esc(shift.to) + '</b>' +
        '<time>' + new Date(shift.at).toLocaleString('ar-EG') + '</time><p>' +
        esc(shift.notes || 'لا توجد ملاحظات') + '</p><small>وقت التسليم: ' +
        esc(String(shift.activeTables)) + ' طاولة مفتوحة · ' +
        esc(String(shift.pendingItems)) + ' صنف لم يخرج</small></article>';
    }).join('');

    var warning = registered && limit > registered ?
      '<p class="warning">حد الطاولات المفتوحة أعلى من عدد الطاولات المسجلة.</p>' : '';
    var filters = '<nav class="table-filters" id="managerFilters" aria-label="فلترة حالة الطاولات">' +
      [['open', 'مفتوحة', openSessions.length], ['closed', 'مقفولة', closedSessions.length + emptyTables.length],
        ['all', 'الكل', allCards.length]].map(function (filter) {
        return '<button type="button" class="filter-chip ' +
          (managerFilter === filter[0] ? 'selected' : '') + '" data-filter="' + filter[0] +
          '" aria-pressed="' + (managerFilter === filter[0]) + '">' + filter[1] +
          ' <b>' + filter[2] + '</b></button>';
      }).join('') + '</nav>';
    var empty = registered ? 'لا توجد طاولات أو جلسات مطابقة للفلتر.' :
      'اضبط عدد الطاولات لعرض خريطة الصالة.';

    root.innerHTML = '<header class="top"><img src="assets/brand.png" alt="SKYOWN">' +
      '<div><b>SKYOWN</b><small>كافيه ومطعم ونادي فروسية</small></div>' +
      '<nav><a href="waiter.html">شاشة الويتر</a><a href="kitchen.html">شاشة المطبخ</a><a href="./?table=01">منيو العميل</a></nav></header>' +
      '<section class="dashhead"><span class="eyebrow">FLOOR OVERVIEW</span><h1>شاشة الإدارة</h1>' +
      '<p>متابعة مباشرة لطاولات الصالة والطلبات وحالة تقديمها.</p></section>' +
      '<section class="manager-stats"><article><span>عدد الطاولات المسجلة</span><b>' +
      (registered || 'غير محدد') + '</b></article><article><span>الطاولات المفتوحة الآن</span><b>' +
      activeTables.length + '</b></article><article><span>الحد المسموح بفتحه</span><b>' +
      (limit || 'غير محدد') + '</b></article><article><span>أصناف لم تخرج من المطبخ</span><b>' +
      pendingItems + '</b></article></section>' +
      '<section class="manager-panel"><h2>إعداد الطاولات</h2><p class="muted">سجّل عدد طاولات المكان والحد الأقصى للطاولات المفتوحة في الوقت نفسه.</p>' +
      '<form id="floorConfig" class="inline-form"><label>عدد الطاولات<input name="tables" type="number" min="1" max="200" value="' +
      (registered || '') + '" required></label><label>حد الطاولات المفتوحة<input name="limit" type="number" min="1" max="200" value="' +
      (limit || '') + '" required></label><button class="primary">حفظ الإعدادات</button></form>' + warning + '</section>' +
      '<section class="manager-panel"><header class="panel-head"><div><h2>حالة الصالة الآن</h2>' +
      '<p class="muted">يتم تحديث العرض تلقائيًا كل 5 ثوانٍ.</p></div><span class="live-dot">● مباشر</span></header>' +
      filters + '<div class="floor-grid">' + (cards || '<div class="empty">' + empty + '</div>') +
      '</div></section><section class="manager-panel"><h2>تسليم الوردية</h2>' +
      '<p class="muted">سجّل الموظفين والملاحظات، مع ملخص الطاولات والأصناف المعلقة وقت التسليم.</p>' +
      '<form id="handover" class="handover-form"><label>تسليم من<input name="from" required maxlength="50" placeholder="اسم الموظف المنصرف"></label>' +
      '<label>استلام إلى<input name="to" required maxlength="50" placeholder="اسم الموظف المستلم"></label>' +
      '<label>ملاحظات الوردية<textarea name="notes" rows="3" maxlength="500" placeholder="طلبات معلقة أو ملاحظات مهمة"></textarea></label>' +
      '<button class="primary">تسجيل تسليم الوردية</button></form><div class="shift-history">' +
      (shifts || '<p class="muted">لا يوجد تسليم ورديات مسجل.</p>') + '</div></section>' +
      '<section class="manager-panel danger-zone"><h2>مسح بيانات البرنامج</h2>' +
      '<p>يمسح الطلبات وإعداد الطاولات وسجل الورديات المحفوظة في هذا المتصفح.</p>' +
      '<button type="button" class="danger-button" id="clearProgramData">مسح بيانات البرنامج</button></section>';

    root.querySelectorAll('#managerFilters [data-filter]').forEach(function (button) {
      button.onclick = function () { managerFilter = button.dataset.filter; render(); };
    });
    root.querySelector('#floorConfig').onsubmit = function (event) {
      event.preventDefault();
      var form = new FormData(event.currentTarget);
      localStorage.setItem(CONFIG_KEY, JSON.stringify({
        tables: Number(form.get('tables')), limit: Number(form.get('limit'))
      }));
      render();
    };
    root.querySelector('#handover').onsubmit = function (event) {
      event.preventDefault();
      var form = new FormData(event.currentTarget), currentOrders = orders(), opened = {};
      currentOrders.filter(function (order) { return order.status !== 'closed'; }).forEach(function (order) {
        opened[order.table] = true;
      });
      var records = read(SHIFT_KEY, []);
      records.push({
        from: form.get('from').trim(), to: form.get('to').trim(), notes: form.get('notes').trim(),
        at: new Date().toISOString(), activeTables: Object.keys(opened).length,
        pendingItems: currentOrders.filter(function (order) {
          return ['new', 'accepted', 'preparing', 'ready'].indexOf(order.status) !== -1;
        }).reduce(function (sum, order) {
          return sum + order.items.reduce(function (itemSum, item) { return itemSum + item.qty; }, 0);
        }, 0)
      });
      localStorage.setItem(SHIFT_KEY, JSON.stringify(records));
      render();
    };
    root.querySelector('#clearProgramData').onclick = function () {
      if (!window.confirm('مسح بيانات البرنامج من هذا المتصفح؟ سيتم حذف الطلبات وإعدادات الطاولات وسجل الورديات، ولا يمكن التراجع عن المسح.')) return;
      [localStorage, sessionStorage].forEach(function (storage) {
        var keys = [];
        for (var index = 0; index < storage.length; index++) {
          var key = storage.key(index);
          if (key && key.indexOf('skyown-') === 0) keys.push(key);
        }
        keys.forEach(function (key) { storage.removeItem(key); });
      });
      render();
      window.alert('تم مسح بيانات البرنامج من هذا المتصفح.');
    };
  }

  function refreshIfIdle() {
    if (root.contains(document.activeElement) && document.activeElement.closest('form')) return;
    render();
  }

  render();
  window.addEventListener('storage', refreshIfIdle);
  window.setInterval(refreshIfIdle, 5000);
}());
