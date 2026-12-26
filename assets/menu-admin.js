// SKYOWN menu editor (menu-admin.html): see the menu, change prices, turn items available or
// unavailable, add items and delete items. Uses the same staff sign-in and session as the other
// staff screens (assets/supabase-client.js). Needs assets/menu-admin-logic.js.
// Every change goes through a database function (RPC) that checks the role again on the server.
(function () {
  'use strict';

  var SD = window.SkyownDb;
  var M = window.SkyownMenuAdmin;
  var root = document.getElementById('root');
  if (!SD || !M || !root) return;

  // Live items only (deleted ones are filtered by the server too). Needs 007 (menu_items.deleted_at).
  var MENU_PATH = '/rest/v1/menu_categories?select=id,name_ar,name_en,sort_order,is_active,' +
    'menu_items(id,name_ar,name_en,price_egp,description_ar,sort_order,is_available,deleted_at)' +
    '&is_active=eq.true&menu_items.deleted_at=is.null&order=sort_order.asc&menu_items.order=sort_order.asc';
  var ME_PATH = '/rest/v1/staff_members?select=display_name,role,restaurant_id&is_active=eq.true&auth_user_id=eq.';

  var staff = null;
  var categories = [];
  var query = '';
  var openCats = {};     // category id -> true when opened by the member
  var pending = {};      // item id -> true while a save is running (stops double submit)
  var rowMsg = {};       // item id -> { text, kind } shown under the row
  var addBusy = false;
  var addCat = '';
  var busy = false;      // sign-in in progress
  var dialogItem = null; // item id waiting for the delete confirmation
  var searchTimer = null;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function trim(s) { return String(s || '').replace(/^\s+|\s+$/g, ''); }
  function canEdit() { return !!staff && M.canConfigure(staff.role); }

  function notice(text, kind) {
    var el = document.getElementById('notice');
    if (!el) return;
    el.textContent = text || '';
    el.hidden = !text;
    el.className = 'warning' + (kind === 'ok' ? ' is-ok' : '');
  }

  function frame(inner) {
    root.innerHTML = '<main class="app"><header class="top"><img src="assets/brand.png" alt="SKYOWN">' +
      '<div><b>SKYOWN</b><small>إدارة المنيو</small></div></header>' + inner + '</main>';
  }

  function setupScreen(msg) {
    frame('<section class="welcome"><h1>الربط بقاعدة البيانات مش جاهز</h1>' +
      '<p>' + esc(msg) + '</p>' +
      '<p>لازم الإعدادات تتملّى الأول. كلّم اللي جهز الموقع.</p></section>');
  }

  // ---------- sign in (same flow as manager-tables.html) ----------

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
    staff = null;
    frame('<section class="welcome"><span class="eyebrow">MENU</span><h1>دخول إدارة المنيو</h1>' +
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
        else if (err.status === 400 || err.status === 422) notice('الإيميل أو الباسورد غلط.');
        else notice(M.errorText(err));
      });
    };
  }

  // ---------- screen ----------

  function addPanelHtml() {
    return '<details class="manager-panel menu-add" id="addPanel">' +
      '<summary>إضافة صنف جديد</summary>' +
      '<form class="menu-form" data-form="add" novalidate>' +
      '<label>القسم<select name="category" id="addCat" required></select></label>' +
      '<p class="field-error" data-err="category" hidden></p>' +
      '<label>اسم الصنف (عربي)<input name="name_ar" maxlength="120" required autocomplete="off" placeholder="مثال: فرخة مشوية"></label>' +
      '<p class="field-error" data-err="name" hidden></p>' +
      '<label>الاسم بالإنجليزي (اختياري)<input name="name_en" maxlength="120" autocomplete="off" placeholder="Grilled chicken"></label>' +
      '<p class="field-error" data-err="name_en" hidden></p>' +
      '<label>السعر (ج.م)<input name="price" inputmode="decimal" autocomplete="off" placeholder="مثال: 85"></label>' +
      '<p class="field-error" data-err="price" hidden></p>' +
      '<label>وصف (اختياري)<textarea name="description_ar" maxlength="500" rows="2" placeholder="مكوّنات أو تفاصيل قصيرة"></textarea></label>' +
      '<p class="field-error" data-err="description" hidden></p>' +
      '<p class="muted">الصنف الجديد بيتضاف متاح للزباين على طول. تقدر تقفله بعد كده.</p>' +
      '<button class="primary" type="submit" data-add-submit>إضافة الصنف</button>' +
      '<p class="row-status" data-add-status role="status"></p>' +
      '</form></details>';
  }

  function start(me) {
    staff = me;
    var mode = SD.mode();
    if (mode === 'fallback') { setupScreen('إدارة المنيو بتحتاج قاعدة البيانات مربوطة، والإعدادات لسه فاضية.'); return; }
    frame('<section class="dashhead"><span class="eyebrow">MENU</span><h1>إدارة المنيو</h1>' +
      '<p>' + esc(me.display_name || '') + ' · ' + esc(M.roleLabel(me.role)) + '</p>' +
      '<p class="muted" id="summary"></p>' +
      '<button class="switch-guest" type="button" data-act="logout">خروج</button></section>' +
      '<p class="warning" id="notice" role="status" hidden></p>' +
      (canEdit() ? addPanelHtml() : '<p class="muted menu-note">إنت داخل كموظف، تقدر تشوف المنيو بس. التعديل للمالك أو المدير.</p>') +
      '<section class="manager-panel menu-list"><div class="panel-head"><h2>الأقسام والأصناف</h2>' +
      '<button class="switch-guest" type="button" data-act="reload">تحديث</button></div>' +
      '<label class="search-label">ابحث باسم الصنف' +
      '<input id="search" type="search" autocomplete="off" placeholder="مثال: كباب أو شاي" value="' + esc(query) + '"></label>' +
      '<div id="cats"></div></section>' +
      '<div id="dialogHost"></div>');
    root.onclick = onClick;
    root.onsubmit = onSubmit;
    root.oninput = onInput;
    root.onchange = onChange;
    root.onkeydown = onKey;
    loadAll();
  }

  function loadAll() {
    var cats = root.querySelector('#cats');
    if (cats) cats.innerHTML = '<p class="muted">جاري تحميل المنيو...</p>';
    return SD.staffGet(MENU_PATH).then(function (rows) {
      categories = rows || [];
      notice('');
      redrawAll();
    }, function (err) {
      if (err.status === 401) { SD.signOut(); loginScreen('انتهت الجلسة. سجّل دخول تاني.'); return; }
      notice(M.errorText(err));
      if (cats) cats.innerHTML = '<p class="muted">مش قادرين نعرض المنيو دلوقتي.</p>';
    });
  }

  function redrawAll() {
    refreshSummary();
    renderAddOptions();
    var el = root.querySelector('#cats');
    if (!el) return;
    if (!categories.length) { el.innerHTML = '<p class="muted">مفيش أقسام في المنيو لسه.</p>'; return; }
    var sections = M.buildSections(categories, query);
    if (!sections.length) { el.innerHTML = '<p class="muted">مفيش صنف بالاسم ده. جرب كلمة تانية.</p>'; return; }
    el.innerHTML = sections.map(sectionHtml).join('');
  }

  function refreshSummary() {
    var el = root.querySelector('#summary');
    if (!el) return;
    var t = M.totals(categories);
    el.textContent = 'الأقسام: ' + t.categories + ' · الأصناف: ' + t.items + ' · مش متاحة دلوقتي: ' + t.unavailable;
  }

  function renderAddOptions() {
    var sel = root.querySelector('#addCat');
    if (!sel) return;
    var list = M.activeCategories(categories);
    sel.innerHTML = list.map(function (c) {
      return '<option value="' + esc(c.id) + '">' + esc(c.name_ar) + '</option>';
    }).join('');
    var keep = list.some(function (c) { return c.id === addCat; });
    if (!keep && list.length) addCat = list[0].id;
    if (addCat) sel.value = addCat;
  }

  // ---------- category and row markup (items are drawn only for opened categories) ----------

  function headHtml(info, open) {
    var count = info.searching ? ('عرض ' + info.shown + ' من ' + info.total) : (info.total + ' صنف');
    var off = info.unavailable ? ' · ' + info.unavailable + ' مش متاح' : '';
    return '<button class="cat-head" type="button" data-act="cat" data-cat="' + esc(info.id) +
      '" aria-expanded="' + (open ? 'true' : 'false') + '">' +
      '<span class="cat-name">' + esc(info.name_ar) + '</span>' +
      '<small>' + esc(count + off) + '</small>' +
      '<span class="chev" aria-hidden="true">' + (open ? '−' : '+') + '</span></button>';
  }

  function sectionHtml(sec) {
    var open = sec.searching || !!openCats[sec.id];
    var body = '';
    if (open) {
      body = '<div class="cat-body">' + (sec.items.length
        ? sec.items.map(itemHtml).join('')
        : '<p class="muted">مفيش أصناف في القسم ده.</p>') + '</div>';
    }
    return '<section class="cat-block" data-cat="' + esc(sec.id) + '">' +
      headHtml({
        id: sec.id, name_ar: sec.name_ar, total: sec.total, unavailable: sec.unavailable,
        shown: sec.items.length, searching: sec.searching
      }, open) + body + '</section>';
  }

  function statusHtml(msg) {
    var kind = msg ? msg.kind : 'info';
    return '<p class="row-status is-' + kind + '" data-status role="status">' + esc(msg ? msg.text : '') + '</p>';
  }

  function itemHtml(it) {
    var id = esc(it.id);
    var off = it.is_available === false;
    var dis = pending[it.id] ? ' disabled' : '';
    var msg = rowMsg[it.id];
    var en = it.name_en && it.name_en !== it.name_ar ? '<small>' + esc(it.name_en) + '</small>' : '';
    var desc = it.description_ar ? '<small class="desc">' + esc(it.description_ar) + '</small>' : '';
    var badge = '<span class="badge ' + (off ? 'done' : 'live') + '">' +
      (off ? 'مش متاح للزباين' : 'متاح للزباين') + '</span>';
    var editor = canEdit()
      ? '<form class="price-form" data-form="price" data-item="' + id + '">' +
        '<label>السعر (ج.م)<input name="price" inputmode="decimal" autocomplete="off"' + dis +
        ' value="' + esc(M.priceInputValue(it.price_egp)) + '"></label>' +
        '<button class="primary" type="submit"' + dis + '>احفظ السعر</button>' + statusHtml(msg) + '</form>' +
        '<div class="menu-actions">' +
        '<button type="button" data-act="toggle" data-item="' + id + '"' + dis + '>' +
        (off ? 'خليه متاح للزباين' : 'اقفله، مش متاح') + '</button>' +
        '<button class="danger-button" type="button" data-act="delete" data-item="' + id + '"' + dis + '>امسح الصنف</button>' +
        '</div>'
      : '<p class="muted">السعر: ' + esc(M.priceLabel(it.price_egp)) + '</p>' + statusHtml(msg);
    return '<article class="menu-row' + (off ? ' is-off' : '') + '" data-item="' + id + '">' +
      '<div class="menu-info"><b>' + esc(it.name_ar) + '</b>' + en + desc + badge + '</div>' +
      editor + '</article>';
  }

  // ---------- small DOM helpers ----------

  function rowEl(id) {
    var rows = root.querySelectorAll('.menu-row');
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].getAttribute('data-item') === id) return rows[i];
    }
    return null;
  }

  function catEl(catId) {
    var blocks = root.querySelectorAll('.cat-block');
    for (var i = 0; i < blocks.length; i++) {
      if (blocks[i].getAttribute('data-cat') === catId) return blocks[i];
    }
    return null;
  }

  function findCat(catId) {
    for (var i = 0; i < categories.length; i++) {
      if (categories[i].id === catId) return categories[i];
    }
    return null;
  }

  function rowStatus(id, text, kind) {
    rowMsg[id] = text ? { text: text, kind: kind || 'info' } : null;
    var row = rowEl(id);
    if (!row) return;
    var el = row.querySelector('[data-status]');
    if (el) {
      el.textContent = text || '';
      el.className = 'row-status is-' + (kind || 'info');
    }
  }

  function setRowBusy(id, isBusy) {
    var row = rowEl(id);
    if (!row) return;
    row.querySelectorAll('button, input').forEach(function (el) { el.disabled = isBusy; });
  }

  // Redraws one item row from the loaded data. Keeps what the member typed in the price box.
  function replaceRow(id) {
    var row = rowEl(id);
    var found = M.findItem(categories, id);
    if (!row || !found) return;
    var inp = row.querySelector('input[name=price]');
    var typed = inp ? inp.value : null;
    var tmp = document.createElement('div');
    tmp.innerHTML = itemHtml(found.item);
    var fresh = tmp.firstElementChild;
    row.parentNode.replaceChild(fresh, row);
    if (typed !== null) {
      var ni = fresh.querySelector('input[name=price]');
      if (ni) ni.value = typed;
    }
  }

  // Redraws the header line of one category (counts) without touching its items.
  function refreshHead(catId) {
    var el = catEl(catId);
    var cat = findCat(catId);
    if (!cat) return;
    var sec = M.buildSections([cat], query)[0];
    if (!el || !sec) { redrawAll(); return; }
    var open = sec.searching || !!openCats[catId];
    var head = el.querySelector('.cat-head');
    if (head) {
      head.outerHTML = headHtml({
        id: sec.id, name_ar: sec.name_ar, total: sec.total, unavailable: sec.unavailable,
        shown: sec.items.length, searching: sec.searching
      }, open);
    }
  }

  // Shows a failure. A session problem sends the member to sign in again.
  function fail(err, id) {
    if (err && err.status === 401) {
      SD.signOut();
      loginScreen('انتهت الجلسة. سجّل دخول تاني.');
      return;
    }
    var text = M.errorText(err);
    if (id) rowStatus(id, text, 'err');
    if (!id || text === M.SETUP_TEXT) notice(text);
  }

  // ---------- actions ----------

  function toggleCat(catId) {
    if (!catId) return;
    openCats[catId] = !openCats[catId];
    var el = catEl(catId);
    var cat = findCat(catId);
    if (!el || !cat) return;
    var sec = M.buildSections([cat], query)[0];
    if (!sec) return;
    el.outerHTML = sectionHtml(sec);
  }

  function savePrice(form) {
    var id = form.getAttribute('data-item');
    if (!id || pending[id]) return;
    var found = M.findItem(categories, id);
    if (!found) return;
    var input = form.querySelector('input[name=price]');
    var parsed = M.parsePrice(input.value);
    if (!parsed.ok) {
      rowStatus(id, M.priceErrorText(parsed.reason), 'err');
      input.focus();
      return;
    }
    if (M.isSamePrice(parsed.value, found.item.price_egp)) {
      rowStatus(id, 'السعر ده هو نفسه اللي متسجل قبل كده.', 'info');
      return;
    }
    pending[id] = true;
    setRowBusy(id, true);
    rowStatus(id, 'جاري الحفظ...', 'info');
    SD.staffRpc('staff_set_menu_item_price', { p_item_id: id, p_price_egp: parsed.value }).then(function (res) {
      var value = res && res.price_egp != null ? Number(res.price_egp) : parsed.value;
      M.patchItem(categories, id, { price_egp: value });
      pending[id] = false;
      setRowBusy(id, false);
      var row = rowEl(id);
      if (row) {
        var inp = row.querySelector('input[name=price]');
        if (inp) inp.value = M.priceInputValue(value);
      }
      rowStatus(id, 'تم الحفظ ✅', 'ok');
    }, function (err) {
      pending[id] = false;
      setRowBusy(id, false);
      fail(err, id);
    });
  }

  function toggleItem(id) {
    if (!id || pending[id]) return;
    var found = M.findItem(categories, id);
    if (!found) return;
    var next = found.item.is_available === false;   // off now, so turn it on
    var catId = found.category.id;
    pending[id] = true;
    setRowBusy(id, true);
    rowStatus(id, 'جاري الحفظ...', 'info');
    SD.staffRpc('staff_set_item_availability', { p_item_id: id, p_available: next }).then(function (res) {
      var value = res && typeof res.is_available === 'boolean' ? res.is_available : next;
      M.patchItem(categories, id, { is_available: value });
      pending[id] = false;
      replaceRow(id);
      rowStatus(id, 'تم الحفظ ✅', 'ok');
      refreshHead(catId);
      refreshSummary();
    }, function (err) {
      pending[id] = false;
      setRowBusy(id, false);
      fail(err, id);
    });
  }

  function askDelete(id) {
    if (!id || pending[id]) return;
    var found = M.findItem(categories, id);
    if (!found) return;
    dialogItem = id;
    var host = root.querySelector('#dialogHost');
    if (!host) return;
    host.innerHTML = '<div class="dialog-back"><div class="dialog" role="dialog" aria-modal="true" aria-labelledby="dlgTitle">' +
      '<h2 id="dlgTitle">تمسح الصنف ده؟</h2>' +
      '<p><b>' + esc(found.item.name_ar) + '</b> · ' + esc(M.priceLabel(found.item.price_egp)) + '</p>' +
      '<p class="muted">لو الصنف ده اتطلب قبل كده، هيتشال من المنيو بس، والفواتير القديمة تفضل زي ما هي. ' +
      'لو مااتطلبش قبل كده، بيتمسح خالص.</p>' +
      '<div class="dialog-actions"><button type="button" data-act="dialog-cancel">لا، خليه</button>' +
      '<button class="danger-button" type="button" data-act="dialog-ok">أيوه، امسحه</button></div></div></div>';
    var cancel = host.querySelector('[data-act=dialog-cancel]');
    if (cancel) cancel.focus();
  }

  function closeDialog() {
    dialogItem = null;
    var host = root.querySelector('#dialogHost');
    if (host) host.innerHTML = '';
  }

  function confirmDelete() {
    var id = dialogItem;
    closeDialog();
    if (!id || pending[id]) return;
    var found = M.findItem(categories, id);
    if (!found) return;
    var catId = found.category.id;
    pending[id] = true;
    setRowBusy(id, true);
    rowStatus(id, 'جاري المسح...', 'info');
    SD.staffRpc('staff_delete_menu_item', { p_item_id: id }).then(function (res) {
      pending[id] = false;
      M.removeItem(categories, id);
      delete rowMsg[id];
      var row = rowEl(id);
      if (row) row.parentNode.removeChild(row);
      refreshHead(catId);
      refreshSummary();
      var hidden = res && res.mode === 'hidden';
      notice(hidden
        ? 'الصنف اتشال من المنيو. عشان فيه طلبات قديمة، الفواتير القديمة فضلت زي ما هي.'
        : 'الصنف اتمسح من المنيو.', 'ok');
      window.scrollTo(0, 0);
    }, function (err) {
      pending[id] = false;
      setRowBusy(id, false);
      fail(err, id);
    });
  }

  function clearAddErrors(form) {
    form.querySelectorAll('.field-error').forEach(function (p) { p.hidden = true; p.textContent = ''; });
    addStatus(form, '', 'info');
  }

  function showAddError(form, field, message) {
    var el = form.querySelector('[data-err="' + field + '"]');
    if (!el) { addStatus(form, message, 'err'); return; }
    el.textContent = message;
    el.hidden = false;
  }

  function addStatus(form, text, kind) {
    var el = form.querySelector('[data-add-status]');
    if (!el) return;
    el.textContent = text || '';
    el.className = 'row-status is-' + (kind || 'info');
  }

  function submitAdd(form) {
    if (addBusy) return;
    clearAddErrors(form);
    var r = M.checkNewItem({
      category_id: form.elements.category.value,
      name_ar: form.elements.name_ar.value,
      name_en: form.elements.name_en.value,
      price: form.elements.price.value,
      description_ar: form.elements.description_ar.value
    });
    if (!r.ok) {
      showAddError(form, r.field, r.message);
      var focusName = { name: 'name_ar', description: 'description_ar', category: 'category' }[r.field] || r.field;
      var target = form.querySelector('[name="' + focusName + '"]');
      if (target) target.focus();
      return;
    }
    addBusy = true;
    addCat = r.args.p_category_id;
    var submitBtn = form.querySelector('[data-add-submit]');
    if (submitBtn) submitBtn.disabled = true;
    addStatus(form, 'جاري الإضافة...', 'info');
    SD.staffRpc('staff_add_menu_item', r.args).then(function (res) {
      addBusy = false;
      if (submitBtn) submitBtn.disabled = false;
      if (!res || !res.id) {
        addStatus(form, '');
        loadAll();
        return;
      }
      var cat = findCat(r.args.p_category_id);
      var maxSort = 0;
      ((cat && cat.menu_items) || []).forEach(function (i) {
        if (Number(i.sort_order) > maxSort) maxSort = Number(i.sort_order);
      });
      M.addItem(categories, r.args.p_category_id, {
        id: res.id,
        name_ar: r.args.p_name_ar,
        name_en: r.args.p_name_en || r.args.p_name_ar,
        price_egp: r.args.p_price_egp,
        description_ar: r.args.p_description_ar || '',
        sort_order: maxSort + 1,
        is_available: res.is_available !== false,
        deleted_at: null
      });
      openCats[r.args.p_category_id] = true;
      form.elements.name_ar.value = '';
      form.elements.name_en.value = '';
      form.elements.price.value = '';
      form.elements.description_ar.value = '';
      addStatus(form, '');
      redrawAll();
      notice('تم إضافة الصنف ✅', 'ok');
    }, function (err) {
      addBusy = false;
      if (submitBtn) submitBtn.disabled = false;
      if (err && err.status === 401) { fail(err); return; }
      addStatus(form, M.errorText(err), 'err');
      if (M.errorText(err) === M.SETUP_TEXT) notice(M.SETUP_TEXT);
    });
  }

  // ---------- event wiring (one listener each, on the screen root) ----------

  function onClick(e) {
    var t = e.target;
    if (t && t.classList && t.classList.contains('dialog-back')) { closeDialog(); return; }
    var btn = t && t.closest ? t.closest('button[data-act]') : null;
    if (!btn || btn.disabled) return;
    var act = btn.getAttribute('data-act');
    if (act === 'logout') { SD.signOut(); loginScreen('خرجت من الحساب.'); }
    else if (act === 'reload') loadAll();
    else if (act === 'cat') toggleCat(btn.getAttribute('data-cat'));
    else if (act === 'toggle') toggleItem(btn.getAttribute('data-item'));
    else if (act === 'delete') askDelete(btn.getAttribute('data-item'));
    else if (act === 'dialog-cancel') closeDialog();
    else if (act === 'dialog-ok') confirmDelete();
  }

  function onSubmit(e) {
    var form = e.target;
    var kind = form && form.getAttribute ? form.getAttribute('data-form') : null;
    if (!kind) return;
    e.preventDefault();
    if (kind === 'price') savePrice(form);
    else if (kind === 'add') submitAdd(form);
  }

  function onInput(e) {
    var t = e.target;
    if (!t || t.id !== 'search') return;
    query = t.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(redrawAll, 150);
  }

  function onChange(e) {
    var t = e.target;
    if (t && t.id === 'addCat') addCat = t.value;
  }

  function onKey(e) {
    if (e.key === 'Escape' && dialogItem) closeDialog();
  }

  // ---------- start ----------

  function boot() {
    var mode = SD.mode();
    if (mode === 'fallback') {
      setupScreen('إدارة المنيو بتحتاج قاعدة البيانات مربوطة، والإعدادات لسه فاضية.');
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
