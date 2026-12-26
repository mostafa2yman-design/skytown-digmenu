// SKYOWN Supabase client (no library, plain fetch).
// Exposes window.SkyownDb. Modes:
//   'fallback' : config is empty, the app keeps orders in this browser only
//   'db'       : config is valid, the app talks to Supabase
//   'error'    : config is half filled, the URL is wrong, or the key is not an anon key
(function (root) {
  'use strict';

  var SESSION_KEY = 'skyown-staff-session-v1';
  var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function trimStr(v) {
    return typeof v === 'string' ? v.replace(/^\s+|\s+$/g, '') : '';
  }

  function merge(a, b) {
    var out = {}, k;
    a = a || {};
    b = b || {};
    for (k in a) { if (a.hasOwnProperty(k)) out[k] = a[k]; }
    for (k in b) { if (b.hasOwnProperty(k)) out[k] = b[k]; }
    return out;
  }

  function decodeJwtPayload(token) {
    try {
      var part = token.split('.')[1];
      if (!part) return null;
      part = part.replace(/-/g, '+').replace(/_/g, '/');
      while (part.length % 4) part += '=';
      return JSON.parse(root.atob(part));
    } catch (e) {
      return null;
    }
  }

  // Returns a problem name when the key is not a safe public (anon) key, else null.
  function keyProblem(key) {
    if (key.indexOf('sb_secret_') === 0) return 'service';
    if (key.indexOf('eyJ') === 0) {
      var p = decodeJwtPayload(key);
      if (p && p.role === 'service_role') return 'service';
      if (p && p.role && p.role !== 'anon') return 'wrong';
    }
    return null;
  }

  function config() {
    var c = root.SKYOWN_SUPABASE || {};
    return { url: trimStr(c.url), anonKey: trimStr(c.anonKey) };
  }

  function mode() {
    var c = config();
    if (!c.url && !c.anonKey) return 'fallback';
    if (!c.url || !c.anonKey) return 'error';
    if (!/^https:\/\/[^\s\/]+$/i.test(c.url.replace(/\/+$/, ''))) return 'error';
    if (keyProblem(c.anonKey)) return 'error';
    return 'db';
  }

  function baseUrl() {
    return config().url.replace(/\/+$/, '');
  }

  // Builds an Error with status, PostgREST/Auth code and a short reason. Never includes the key.
  function makeErr(status, data) {
    var code = '', reason = '';
    if (data && typeof data === 'object') {
      code = String(data.code || data.error || '');
      reason = String(data.message || data.error_description || data.msg || '');
    }
    var e = new Error(reason || ('HTTP ' + status));
    e.status = status;
    e.code = code;
    e.reason = reason;
    return e;
  }

  function request(method, path, opts) {
    opts = opts || {};
    if (mode() !== 'db') {
      return Promise.reject(makeErr(0, { code: 'not_configured', message: 'not configured' }));
    }
    var anon = config().anonKey;
    var headers = {
      apikey: anon,
      Authorization: 'Bearer ' + (opts.token || anon),
      'Content-Type': 'application/json'
    };
    if (opts.prefer) headers.Prefer = opts.prefer;
    var init = { method: method, headers: headers, cache: 'no-store' };
    if (opts.body !== undefined) init.body = JSON.stringify(opts.body);
    return root.fetch(baseUrl() + path, init).then(function (res) {
      return res.text().then(function (text) {
        var data = null;
        if (text) {
          try { data = JSON.parse(text); } catch (e) { data = null; }
        }
        if (!res.ok) throw makeErr(res.status, data);
        return data;
      });
    }, function () {
      throw makeErr(0, { code: 'network', message: 'network' });
    });
  }

  // Calls a guest function (granted to anon) such as guest_join_table or guest_place_order.
  function rpcAnon(name, args) {
    return request('POST', '/rest/v1/rpc/' + name, { body: args || {} });
  }

  // Reads public data with the anon key (for example the menu).
  function selectAnon(path) {
    return request('GET', path);
  }

  // ---- staff session (Supabase Auth, email and password) ----

  function loadSession() {
    try {
      var s = JSON.parse(root.localStorage.getItem(SESSION_KEY) || 'null');
      return s && s.access_token ? s : null;
    } catch (e) {
      return null;
    }
  }

  // Tells the page (assets/nav.js) that the staff session changed, so it can update without a reload.
  function notifySession() {
    try {
      if (root.dispatchEvent && root.CustomEvent) root.dispatchEvent(new root.CustomEvent('skyown-session'));
    } catch (e) { /* no event support */ }
  }

  function saveSession(s) {
    try { root.localStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch (e) { /* storage off */ }
    notifySession();
  }

  function clearSession() {
    try { root.localStorage.removeItem(SESSION_KEY); } catch (e) { /* storage off */ }
    notifySession();
  }

  function tokenRequest(grant, body) {
    return request('POST', '/auth/v1/token?grant_type=' + grant, { body: body }).then(function (d) {
      return {
        access_token: d.access_token,
        refresh_token: d.refresh_token,
        expires_at: Date.now() + (Number(d.expires_in) || 3600) * 1000,
        user_id: d.user && d.user.id
      };
    });
  }

  // Password is used once and never stored.
  function signIn(email, password) {
    return tokenRequest('password', { email: trimStr(email), password: String(password || '') }).then(function (s) {
      saveSession(s);
      return s;
    });
  }

  function signOut() {
    clearSession();
  }

  var refreshing = null;

  function refresh() {
    if (refreshing) return refreshing;
    var s = loadSession();
    if (!s || !s.refresh_token) return Promise.reject(makeErr(401, null));
    refreshing = tokenRequest('refresh_token', { refresh_token: s.refresh_token }).then(function (ns) {
      refreshing = null;
      saveSession(ns);
      return ns;
    }, function (err) {
      refreshing = null;
      // Only a rejected refresh token ends the session. A network error keeps it.
      if (err.status === 400 || err.status === 401) clearSession();
      throw err;
    });
    return refreshing;
  }

  function freshSession() {
    var s = loadSession();
    if (!s) return Promise.reject(makeErr(401, null));
    if (s.expires_at - Date.now() > 60000) return Promise.resolve(s);
    return refresh();
  }

  // Signed-in request. Retries once after a token refresh when the server says 401.
  function authed(method, path, opts) {
    return freshSession().then(function (s) {
      return request(method, path, merge(opts, { token: s.access_token })).then(null, function (err) {
        if (err.status !== 401) throw err;
        return refresh().then(function (ns) {
          return request(method, path, merge(opts, { token: ns.access_token }));
        });
      });
    });
  }

  function staffGet(path) {
    return authed('GET', path);
  }

  // Updates rows as the signed-in staff user. RLS hides rows the user may not change,
  // so an empty result means "not allowed" (or the row does not exist).
  function staffPatch(table, query, body) {
    return authed('PATCH', '/rest/v1/' + table + '?' + query, {
      body: body,
      prefer: 'return=representation'
    }).then(function (rows) {
      if (!rows || !rows.length) throw makeErr(403, { code: 'forbidden', message: 'no rows changed' });
      return rows;
    });
  }

  // Inserts one row as the signed-in staff user. RLS rejects the insert for roles that
  // may not configure the restaurant (PostgREST answers 403 with code 42501).
  function staffPost(table, body) {
    return authed('POST', '/rest/v1/' + table, {
      body: body,
      prefer: 'return=representation'
    }).then(function (rows) {
      if (!rows || !rows.length) throw makeErr(403, { code: 'forbidden', message: 'no rows created' });
      return rows[0];
    });
  }

  // Calls a database function as the signed-in staff user. Errors keep their SQLSTATE code.
  function staffRpc(name, args) {
    return authed('POST', '/rest/v1/rpc/' + name, { body: args || {} });
  }

  // ---- pure helpers (also used by the tests) ----

  var NEXT_ITEM = { 'new': 'preparing', 'preparing': 'ready', 'ready': 'served' };

  function nextItemStatus(status) {
    return NEXT_ITEM[status] || null;
  }

  // Order status is derived from its items so the guest sees progress.
  function orderStatusFrom(statuses) {
    var active = [], i;
    for (i = 0; i < statuses.length; i++) {
      if (statuses[i] !== 'cancelled') active.push(statuses[i]);
    }
    if (!active.length) return 'cancelled';
    var served = 0, readyOrServed = 0, started = 0;
    for (i = 0; i < active.length; i++) {
      if (active[i] === 'served') served++;
      if (active[i] === 'ready' || active[i] === 'served') readyOrServed++;
      if (active[i] === 'preparing' || active[i] === 'ready' || active[i] === 'served') started++;
    }
    if (served === active.length) return 'served';
    if (readyOrServed === active.length) return 'ready';
    if (started > 0) return 'preparing';
    return 'new';
  }

  // rows: menu_categories with nested menu_items (see supabase-app.js for the select).
  function buildMenuSections(rows) {
    var out = [], i, j;
    rows = rows || [];
    for (i = 0; i < rows.length; i++) {
      var cat = rows[i];
      var items = [];
      var list = cat.menu_items || [];
      for (j = 0; j < list.length; j++) {
        var it = list[j];
        items.push({
          id: it.id,
          name_ar: it.name_ar,
          name_en: it.name_en,
          price: Number(it.price_egp),
          subheading: it.subheading || '',
          description_ar: it.description_ar || '',
          available: it.is_available === true
        });
      }
      out.push({
        key: cat.source_key,
        name_ar: cat.name_ar,
        name_en: cat.name_en,
        items: items
      });
    }
    return out;
  }

  // Guests see only what can be ordered: available items, and sections that still have one.
  function availableSections(sections) {
    var out = [];
    sections = sections || [];
    for (var i = 0; i < sections.length; i++) {
      var items = (sections[i].items || []).filter(function (it) { return it.available === true; });
      if (items.length) out.push({ key: sections[i].key, name_ar: sections[i].name_ar, name_en: sections[i].name_en, items: items });
    }
    return out;
  }

  // cart: [{menu_item_id, quantity, kitchen_note?}]. Prices are never sent (the server reads them).
  function buildOrderLines(cart) {
    var lines = [];
    for (var i = 0; i < (cart || []).length; i++) {
      var c = cart[i];
      var q = Number(c.quantity);
      if (!UUID_RE.test(String(c.menu_item_id || '')) || Math.floor(q) !== q || q < 1 || q > 20) {
        var e = new Error('invalid cart line');
        e.code = '22023';
        throw e;
      }
      var line = { menu_item_id: c.menu_item_id, quantity: q };
      var note = trimStr(c.kitchen_note || '');
      if (note) line.kitchen_note = note;
      lines.push(line);
    }
    return lines;
  }

  root.SkyownDb = {
    mode: mode,
    keyProblem: function () { return keyProblem(config().anonKey); },
    request: request,
    rpcAnon: rpcAnon,
    selectAnon: selectAnon,
    signIn: signIn,
    signOut: signOut,
    loadSession: loadSession,
    staffGet: staffGet,
    staffPatch: staffPatch,
    staffPost: staffPost,
    staffRpc: staffRpc,
    nextItemStatus: nextItemStatus,
    orderStatusFrom: orderStatusFrom,
    buildMenuSections: buildMenuSections,
    availableSections: availableSections,
    buildOrderLines: buildOrderLines,
    UUID_RE: UUID_RE
  };
})(typeof window !== 'undefined' ? window : globalThis);
