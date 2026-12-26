// SKYOWN top-bar button for staff screens (assets/nav.js).
// Owner and manager see "رجوع للإدارة" (link to manager.html). Floor, kitchen and other staff see
// "تسجيل خروج" (sign out). Signed out, or role not known yet: no button. The decision is in nav-logic.js.
// Staff screens mark <body data-staff> (the QR print page is marked by data-page="print").
// The customer menu (index.html) only gets the management button with ?from=manager and an owner or manager session.
// The role is looked up here once per signed-in user (same staff row the screens read) and kept in memory.
// supabase-client.js fires 'skyown-session' when the session is saved or cleared, so the button
// changes after sign-in or sign-out without a reload. The screens redraw their top bar,
// so an observer adds the right button again after each redraw.
(function () {
  'use strict';

  var body = document.body;
  var root = document.getElementById('root');
  if (!body || !root) return;

  var SD = window.SkyownDb;
  var N = window.SkyownNav;
  if (!SD || !N) return;

  var fromManager = new URLSearchParams(location.search).get('from') === 'manager';
  var staffPage = body.hasAttribute('data-staff') || body.getAttribute('data-page') === 'print';
  if (!staffPage && !fromManager) return;

  var uid = null;   // user id of the signed-in session (null when signed out)
  var role = null;  // staff role for uid (null while unknown or not a staff member)

  function signedUserId() {
    var s = SD.loadSession();
    return s && s.user_id ? s.user_id : null;
  }

  function currentButton() {
    return N.buttonFor(N.navAction({ staffPage: staffPage, fromManager: fromManager, signedIn: !!uid, role: role }));
  }

  // Adds the button the role needs to the top bar and removes any other one. Safe to call often:
  // it changes the page only when something is different.
  function sync() {
    var bar = root.querySelector('.top, .print-toolbar');
    if (!bar) return;
    var want = currentButton();
    var olds = bar.querySelectorAll('.back-to-manager, .nav-signout');
    var i, has = false;
    for (i = 0; i < olds.length; i++) {
      if (want && olds[i].getAttribute('data-kind') === want.kind) has = true;
      else olds[i].parentNode.removeChild(olds[i]);
    }
    if (!want || has) return;
    var el;
    if (want.kind === 'manager') {
      el = document.createElement('a');
      el.className = 'back-to-manager no-print';
      el.href = want.href;
    } else {
      el = document.createElement('button');
      el.type = 'button';
      el.className = 'nav-signout no-print';
      el.setAttribute('data-act', want.act);
    }
    el.setAttribute('data-kind', want.kind);
    el.textContent = want.label;
    bar.appendChild(el);
  }

  // Reads the stored session and, for a new user, the staff role. Errors leave the role unknown (no button).
  function refresh() {
    var id = signedUserId();
    if (!id || SD.mode() !== 'db') {
      uid = null;
      role = null;
      sync();
      return;
    }
    if (id === uid && role) { sync(); return; }
    uid = id;
    role = null;
    sync();
    SD.staffGet('/rest/v1/staff_members?select=role&is_active=eq.true&auth_user_id=eq.' + encodeURIComponent(id))
      .then(function (rows) {
        if (uid !== id) return; // signed out or switched user meanwhile
        role = rows && rows[0] && rows[0].role ? String(rows[0].role) : null;
        sync();
      }, function () {
        if (uid !== id) return;
        role = null;
        sync();
      });
  }

  // The sign-out button uses the screen's own sign-out (data-act="logout"): that handler runs first
  // and redraws the sign-in view, which removes the button. If the button is still on the page, this
  // screen has no sign-out handler (for example the QR print sheet): clear the session and reload,
  // so the screen opens at its sign-in view.
  root.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('.nav-signout') : null;
    if (!b || !b.isConnected) return;
    SD.signOut();
    location.reload();
  });

  window.addEventListener('skyown-session', refresh);
  window.addEventListener('storage', refresh);
  new MutationObserver(sync).observe(root, { childList: true, subtree: true });
  refresh();
}());
