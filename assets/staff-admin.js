// SKYOWN staff and permissions screen (staff-admin.html). Owner only.
// The owner links an existing Supabase login (made in the Supabase dashboard) to a role here,
// changes roles, and switches accounts off or on. Every change goes through a database function
// (RPC) that checks the owner again on the server. Needs assets/staff-admin-logic.js.
(function () {
  'use strict';

  var SD = window.SkyownDb;
  var S = window.SkyownStaffAdmin;
  var root = document.getElementById('root');
  if (!SD || !S || !root) return;

  var ME_PATH = '/rest/v1/staff_members?select=display_name,role,restaurant_id&is_active=eq.true&auth_user_id=eq.';

  var staff = null;      // the signed-in member (display_name, role)
  var list = [];         // staff rows from staff_list
  var busy = false;      // sign-in in progress
  var pending = {};      // key -> true while a request runs (stops double submit)
  var rowMsg = {};       // staff id -> { text, kind } shown under the row
  var addErrors = {};    // field -> message for the add form
  var dialogId = null;   // staff id waiting for the switch-off confirmation

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function trim(s) { return String(s == null ? '' : s).replace(/^\s+|\s+$/g, ''); }

  function notice(text, kind) {
    var el = document.getElementById('notice');
    if (!el) return;
    el.textContent = text || '';
    el.hidden = !text;
    el.className = 'warning' + (kind === 'ok' ? ' is-ok' : '');
  }

  function frame(inner) {
    root.innerHTML = '<main class="app"><header class="top"><img src="assets/brand.png" alt="SKYOWN">' +
      '<div><b>SKYOWN</b><small>المستخدمين والصلاحيات</small></div></header>' + inner + '</main>';
  }

  function setupScreen(msg) {
    frame('<section class="welcome"><h1>الربط بقاعدة البيانات مش جاهز</h1>' +
      '<p>' + esc(msg) + '</p>' +
      '<p>لازم الإعدادات تتملّى الأول. كلّم اللي جهز الموقع.</p></section>');
  }

  // ---------- sign in (same flow as menu-admin.html) ----------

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
    list = [];
    frame('<section class="welcome"><span class="eyebrow">STAFF</span><h1>دخول المستخدمين والصلاحيات</h1>' +
      '<p>سجّل بالإيميل والباسورد بتوعك. الصفحة دي للمالك بس.</p>' +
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
        else notice(S.errorText(err));
      });
    };
  }

  // ---------- screen ----------

  function roleOptions(selected) {
    return S.ROLES.map(function (r) {
      return '<option value="' + esc(r) + '"' + (r === selected ? ' selected' : '') + '>' + esc(S.roleLabel(r)) + '</option>';
    }).join('');
  }

  function legendHtml() {
    return '<section class="manager-panel staff-legend"><h2>الأدوار وإيه اللي كل دور يقدر يعمله</h2><ul>' +
      S.ROLES.map(function (r) {
        return '<li><b>' + esc(S.roleLabel(r)) + ':</b> ' + esc(S.roleDescription(r)) + '</li>';
      }).join('') +
      '</ul><p class="muted">الصلاحيات دي متفعّلة على السيرفر، فالشاشة مش بتكفي لوحدها.</p></section>';
  }

  function addFormHtml() {
    return '<section class="manager-panel staff-add"><h2>ضيف موظف أو اربط حساب</h2>' +
      '<div class="howto"><p><b>اعمل الحساب من Supabase:</b> Authentication ← Users ← Add user (فعّل Auto Confirm)، وبعدين اكتب الإيميل هنا واختار الدور.</p>' +
      '<p class="muted">الباسورد بتعمله إنت في Supabase، مش هنا. ما تبعتهوش في الشات لحد. الموظف بيدخل بالإيميل والباسورد من شاشته.</p></div>' +
      '<form class="staff-form" data-form="add" novalidate>' +
      '<label>الإيميل<input name="email" type="email" maxlength="254" autocomplete="off" placeholder="name@example.com"></label>' +
      '<p class="field-error" data-err="email" hidden></p>' +
      '<label>الاسم اللي يظهر<input name="name" maxlength="60" autocomplete="off" placeholder="مثال: سارة"></label>' +
      '<p class="field-error" data-err="name" hidden></p>' +
      '<label>الدور<select name="role">' + roleOptions('floor') + '</select></label>' +
      '<p class="field-error" data-err="role" hidden></p>' +
      '<button class="primary" type="submit" data-add-submit>ربط الحساب بالدور ده</button>' +
      '<p class="row-status" data-add-status role="status"></p>' +
      '</form></section>';
  }

  function start(me) {
    staff = me;
    var mode = SD.mode();
    if (mode === 'fallback') { setupScreen('صفحة المستخدمين بتحتاج قاعدة البيانات مربوطة، والإعدادات لسه فاضية.'); return; }
    var head = '<section class="dashhead"><span class="eyebrow">STAFF</span><h1>المستخدمين والصلاحيات</h1>' +
      '<p>' + esc(me.display_name || '') + ' · ' + esc(S.roleLabel(me.role)) + '</p>' +
      '<button class="switch-guest" type="button" data-act="logout">خروج</button></section>' +
      '<p class="warning" id="notice" role="status" hidden></p>';
    root.onclick = onClick;
    root.onsubmit = onSubmit;
    root.onchange = onChange;
    root.onkeydown = onKey;
    if (!S.isOwner(me.role)) {
      frame(head + '<section class="welcome"><h1>الصفحة دي للمالك بس</h1>' +
        '<p>إنت داخل كموظف، ومش هتقدر تضيف موظفين ولا تغيّر صلاحياتهم. كلّم المالك لو محتاج حاجة.</p>' +
        (me.role === 'manager' ? '<p><a href="manager.html">رجوع للإدارة</a></p>' : '') + '</section>');
      return;
    }
    frame(head + legendHtml() + addFormHtml() +
      '<section class="manager-panel staff-list"><div class="panel-head"><h2>الموظفين</h2>' +
      '<button class="switch-guest" type="button" data-act="reload">تحديث</button></div>' +
      '<div id="staffList"><p class="muted">جاري تحميل الموظفين...</p></div></section>' +
      '<div id="dialogHost"></div>');
    loadList();
  }

  function loadList() {
    var el = root.querySelector('#staffList');
    if (el) el.innerHTML = '<p class="muted">جاري تحميل الموظفين...</p>';
    return SD.staffRpc('staff_list', {}).then(function (rows) {
      list = S.sortStaff(rows || []);
      notice('');
      redrawList();
    }, function (err) {
      if (err.status === 401) { SD.signOut(); loginScreen('انتهت الجلسة. سجّل دخول تاني.'); return; }
      notice(S.errorText(err));
      if (el) el.innerHTML = '<p class="muted">مش قادرين نعرض الموظفين دلوقتي.</p>';
    });
  }

  function rowHtml(row) {
    var self = S.isSelf(row);
    var off = row.is_active === false;
    var msg = rowMsg[row.id];
    var email = row.email ? esc(row.email) : 'مفيش إيميل متسجل';
    var actions = '';
    if (S.canDeactivate(row)) {
      actions = '<button type="button" class="danger-button" data-act="ask-off" data-id="' + esc(row.id) + '">وقّف الحساب</button>';
    } else if (S.canReactivate(row)) {
      actions = '<button type="button" data-act="on" data-id="' + esc(row.id) + '"' +
        (pending['on:' + row.id] ? ' disabled' : '') + '>فعّل الحساب تاني</button>';
    }
    return '<article class="staff-row' + (off ? ' is-off' : '') + '" data-id="' + esc(row.id) + '">' +
      '<div class="staff-info"><b>' + esc(row.display_name || '') + '</b>' +
      (self ? ' <span class="badge">إنت</span>' : '') +
      '<small>' + email + '</small>' +
      '<span class="badge">' + esc(S.roleLabel(row.role)) + '</span> ' +
      '<span class="badge ' + (off ? 'is-off' : 'is-on') + '">' + esc(S.statusLabel(row)) + '</span></div>' +
      (self ? '<p class="muted">ده حسابك. مينفعش تغيّر دورك ولا توقفه بنفسك.</p>' :
        '<form class="role-form" data-form="role" data-id="' + esc(row.id) + '">' +
        '<label>الدور<select name="role"' + (pending['role:' + row.id] ? ' disabled' : '') + '>' + roleOptions(row.role) + '</select></label>' +
        '<button type="submit" class="primary"' + (pending['role:' + row.id] ? ' disabled' : '') + '>احفظ الدور</button>' +
        '</form>') +
      (actions ? '<div class="staff-actions">' + actions + '</div>' : '') +
      '<p class="row-status is-' + (msg ? msg.kind : 'info') + '" data-status role="status">' + esc(msg ? msg.text : '') + '</p>' +
      '</article>';
  }

  function redrawList() {
    var el = root.querySelector('#staffList');
    if (!el) return;
    if (!list.length) { el.innerHTML = '<p class="muted">مفيش موظفين لسه. ضيف أول موظف من فوق.</p>'; return; }
    el.innerHTML = list.map(rowHtml).join('');
  }

  function rowById(id) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  function setRowStatus(id, text, kind) {
    rowMsg[id] = text ? { text: text, kind: kind || 'info' } : null;
    var el = root.querySelector('.staff-row[data-id="' + cssEsc(id) + '"] [data-status]');
    if (el) {
      el.textContent = text || '';
      el.className = 'row-status is-' + (kind || 'info');
    }
  }

  function cssEsc(s) { return String(s).replace(/["\\]/g, '\\$&'); }

  function setAddStatus(text, kind) {
    var el = root.querySelector('[data-add-status]');
    if (!el) return;
    el.textContent = text || '';
    el.className = 'row-status is-' + (kind || 'info');
  }

  function setAddErrors(errors) {
    ['email', 'name', 'role'].forEach(function (k) {
      var el = root.querySelector('[data-err="' + k + '"]');
      if (!el) return;
      el.textContent = errors[k] || '';
      el.hidden = !errors[k];
    });
  }

  // Shared failure path: a dead session sends the member back to sign-in.
  function fail(err, id) {
    if (err.status === 401) { SD.signOut(); loginScreen('انتهت الجلسة. سجّل دخول تاني.'); return; }
    if (id) setRowStatus(id, S.errorText(err), 'err');
    else notice(S.errorText(err));
  }

  // ---------- actions ----------

  function addStaff(form) {
    if (pending.add) return;
    var r = S.checkNewStaff({
      email: form.querySelector('input[name=email]').value,
      name: form.querySelector('input[name=name]').value,
      role: form.querySelector('select[name=role]').value
    });
    addErrors = r.errors;
    setAddErrors(r.errors);
    if (!r.ok) { setAddStatus(''); return; }
    pending.add = true;
    var btn = form.querySelector('[data-add-submit]');
    if (btn) btn.disabled = true;
    setAddStatus('جاري الربط...');
    SD.staffRpc('staff_link_user', r.args).then(function (row) {
      pending.add = false;
      if (btn) btn.disabled = false;
      form.querySelector('input[name=email]').value = '';
      form.querySelector('input[name=name]').value = '';
      setAddErrors({});
      setAddStatus('تم. الحساب ده دلوقتي ' + S.roleLabel(row && row.role || r.args.p_role) + ' ويقدر يدخل من شاشته.', 'ok');
      return loadList();
    }, function (err) {
      pending.add = false;
      if (btn) btn.disabled = false;
      if (err.status === 401) { fail(err); return; }
      setAddStatus(S.errorText(err), 'err');
    });
  }

  function changeRole(form) {
    var id = form.getAttribute('data-id');
    var key = 'role:' + id;
    if (pending[key]) return;
    var row = rowById(id);
    var role = form.querySelector('select[name=role]').value;
    if (!row || !S.canChangeRole(row)) return;
    if (role === row.role) { setRowStatus(id, 'الدور ده هو نفسه الحالي.', 'info'); return; }
    pending[key] = true;
    setRowStatus(id, 'جاري الحفظ...', 'info');
    redrawList();
    SD.staffRpc('staff_set_role', { p_staff_id: id, p_role: role }).then(function () {
      pending[key] = false;
      rowMsg[id] = { text: 'تم حفظ الدور.', kind: 'ok' };
      return loadList();
    }, function (err) {
      pending[key] = false;
      if (err.status === 401) { fail(err); return; }
      rowMsg[id] = { text: S.errorText(err), kind: 'err' };
      redrawList();
    });
  }

  function setActive(id, active) {
    var key = (active ? 'on:' : 'off:') + id;
    if (pending[key]) return;
    pending[key] = true;
    rowMsg[id] = { text: active ? 'جاري التفعيل...' : 'جاري التوقيف...', kind: 'info' };
    redrawList();
    SD.staffRpc('staff_set_active', { p_staff_id: id, p_active: active }).then(function () {
      pending[key] = false;
      rowMsg[id] = { text: active ? 'تم تفعيل الحساب.' : 'تم توقيف الحساب. مش هيقدر يدخل الشاشات لحد ما تفعّله تاني.', kind: 'ok' };
      return loadList();
    }, function (err) {
      pending[key] = false;
      if (err.status === 401) { fail(err); return; }
      rowMsg[id] = { text: S.errorText(err), kind: 'err' };
      redrawList();
    });
  }

  // ---------- confirmation dialog (not a browser alert) ----------

  function openDialog(id) {
    var row = rowById(id);
    if (!row || !S.canDeactivate(row)) return;
    dialogId = id;
    var host = root.querySelector('#dialogHost');
    if (!host) return;
    host.innerHTML = '<div class="dialog-back">' +
      '<div class="dialog" role="dialog" aria-modal="true" aria-labelledby="dlgTitle">' +
      '<h2 id="dlgTitle">توقيف الحساب؟</h2>' +
      '<p>' + esc(row.display_name || 'الموظف ده') + ' مش هيقدر يدخل الشاشات بعد كده، لحد ما تفعّله تاني. البيانات القديمة (الطلبات وغيرها) بتفضل زي ما هي.</p>' +
      '<div class="dialog-actions">' +
      '<button type="button" data-act="dialog-cancel">لا، خليه شغال</button>' +
      '<button type="button" class="danger-button" data-act="dialog-ok">أيوه، وقّف الحساب</button>' +
      '</div></div></div>';
    var cancel = host.querySelector('[data-act="dialog-cancel"]');
    if (cancel) cancel.focus();
  }

  function closeDialog() {
    dialogId = null;
    var host = root.querySelector('#dialogHost');
    if (host) host.innerHTML = '';
  }

  // ---------- wiring ----------

  function onClick(e) {
    var t = e.target;
    if (!t || !t.closest) return;
    // A click on the dark backdrop (not on the box itself) closes the dialog.
    if (t.classList && t.classList.contains('dialog-back')) { closeDialog(); return; }
    var btn = t.closest('[data-act]');
    if (!btn || btn.disabled) return;
    var act = btn.getAttribute('data-act');
    var id = btn.getAttribute('data-id');
    if (act === 'logout') { SD.signOut(); loginScreen(); return; }
    if (act === 'reload') { loadList(); return; }
    if (act === 'ask-off') { openDialog(id); return; }
    if (act === 'dialog-cancel') { closeDialog(); return; }
    if (act === 'dialog-ok') {
      var target = dialogId;
      closeDialog();
      if (target) setActive(target, false);
      return;
    }
    if (act === 'on') { setActive(id, true); return; }
  }

  function onSubmit(e) {
    e.preventDefault();
    var form = e.target;
    var kind = form.getAttribute && form.getAttribute('data-form');
    if (kind === 'add') addStaff(form);
    else if (kind === 'role') changeRole(form);
  }

  function onChange(e) {
    // Clears the field message as soon as the member changes the box.
    var name = e.target && e.target.name;
    if (!name || !e.target.form || e.target.form.getAttribute('data-form') !== 'add') return;
    var key = name;
    var el = root.querySelector('[data-err="' + key + '"]');
    if (el) { el.hidden = true; el.textContent = ''; }
  }

  function onKey(e) {
    if (e.key === 'Escape' && dialogId) closeDialog();
  }

  // ---------- start ----------

  if (SD.mode() === 'fallback') {
    setupScreen('صفحة المستخدمين بتحتاج قاعدة البيانات مربوطة، والإعدادات لسه فاضية.');
    return;
  }
  loadStaff().then(start, function (err) {
    loginScreen(err.status === 403 ? 'الحساب ده مش موظف مفعّل. كلّم صاحب المطعم.' : '');
  });
})();
