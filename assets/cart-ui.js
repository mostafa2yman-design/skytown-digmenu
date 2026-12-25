// SKYOWN floating cart button and cart sheet for the guest page (index.html).
// Shared by the local test mode (assets/app.js) and the database mode (assets/supabase-app.js).
// Each mode mounts an adapter that knows its own cart data:
//   lines()   -> [{id, name, price, qty}]     current cart lines
//   sent()    -> number                       total of orders already sent in this session
//   sentCount() -> number|null                 how many orders were sent in this session (null = not known yet)
//   visible() -> boolean                      show the button at all (false when the page is locked)
//   anchor()  -> element                      the bottom order bar the button sits above
//   step(id, delta), remove(id), send()       change the cart / submit (each mode keeps its own rules)
//   note      -> string                       optional short note shown in the sheet
// The bottom bar has an element with id="cartHint": this file fills it with the choosing / sent text.
// The elements live in <body>, outside #root, so re-rendering the menu does not remove them.
(function (root) {
  'use strict';

  var L = root.SkyownCartLogic;
  var doc = root.document;
  var adapter = null;
  var wrap = null, fab = null, sheet = null;
  var isOpen = false;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function ensureDom() {
    if (wrap) return;
    wrap = doc.createElement('div');
    wrap.className = 'cartfab-wrap';
    wrap.hidden = true;
    wrap.innerHTML = '<button type="button" class="cartfab" aria-haspopup="dialog" aria-expanded="false" aria-controls="cartSheet">' +
      '<span class="cartfab-count" aria-hidden="true"></span><span class="cartfab-text" aria-live="polite"></span></button>';
    doc.body.appendChild(wrap);
    fab = wrap.querySelector('.cartfab');
    fab.addEventListener('click', openSheet);

    sheet = doc.createElement('div');
    sheet.id = 'cartSheet';
    sheet.className = 'cart-sheet';
    sheet.hidden = true;
    sheet.innerHTML = '<div class="cart-sheet-backdrop" data-act="close"></div>' +
      '<section class="cart-sheet-panel" role="dialog" aria-modal="true" aria-labelledby="cartSheetTitle">' +
      '<header class="cart-sheet-head"><h2 id="cartSheetTitle">سلة الطلب</h2>' +
      '<button type="button" class="cart-close" data-act="close">إغلاق</button></header>' +
      '<div class="cart-sheet-body"></div>' +
      '<footer class="cart-sheet-foot"><p class="cart-sheet-note" hidden></p>' +
      '<p class="cart-sheet-status" role="status"></p>' +
      '<button type="button" class="primary cart-send" data-act="send">إرسال الطلب للمطبخ</button></footer>' +
      '</section>';
    doc.body.appendChild(sheet);
    sheet.addEventListener('click', onSheetClick);
    sheet.addEventListener('keydown', onSheetKey);
    root.addEventListener('resize', fit);
  }

  function pageRoot() {
    return doc.getElementById('root');
  }

  // Keeps the button 8px above the bottom bar, whatever its height (safe area included).
  function fit() {
    if (!wrap || !adapter) return;
    var bar = adapter.anchor ? adapter.anchor() : null;
    var h = bar && bar.getClientRects().length ? bar.offsetHeight : 0;
    wrap.style.bottom = (h + 8) + 'px';
  }

  // The collapsed button shows only the number of items (no price). The price is inside the opened sheet.
  function renderFab(totals, sent) {
    var state = L.buttonState(totals, sent);
    var count = fab.querySelector('.cartfab-count');
    count.textContent = state.count ? String(state.count) : '';
    count.hidden = !state.count;
    fab.querySelector('.cartfab-text').textContent = state.text;
    fab.setAttribute('aria-label', state.text + (state.count ? '، ' + state.count : '') + '، اضغط لفتح السلة');
  }

  function renderSheet() {
    var body = sheet.querySelector('.cart-sheet-body');
    var lines = adapter.lines() || [];
    var totals = L.totals(lines);
    var sent = adapter.sent();
    var grand = L.grandTotal(totals.total, sent);
    var list = lines.length
      ? '<ul class="cart-lines">' + lines.map(function (line) {
        var name = esc(line.name);
        var id = esc(line.id);
        return '<li class="cart-line"><div class="cart-line-info"><b>' + name + '</b>' +
          '<small>سعر الصنف: ' + L.formatEgp(line.price) + ' ج.م</small></div>' +
          '<b class="cart-line-total">' + L.formatEgp(L.lineTotal(line.qty, line.price)) + ' ج.م</b>' +
          '<div class="cart-line-actions"><div class="cart-qty" role="group" aria-label="كمية ' + name + '">' +
          '<button type="button" data-act="dec" data-id="' + id + '" aria-label="قلّل كمية ' + name + '">−</button>' +
          '<span>' + Number(line.qty) + '</span>' +
          '<button type="button" data-act="inc" data-id="' + id + '" aria-label="زوّد كمية ' + name + '">+</button></div>' +
          '<button type="button" class="cart-remove" data-act="rm" data-id="' + id + '" aria-label="امسح ' + name + ' من السلة">امسح الصنف</button>' +
          '</div></li>';
      }).join('') + '</ul>'
      : '<p class="cart-empty">السلة فاضية. ضيف أصناف من المنيو.</p>';
    body.innerHTML = list +
      '<div class="cart-totals">' +
      '<div><span>السلة دي (لسه متبعتتش)</span><b>' + L.formatEgp(totals.total) + ' ج.م</b></div>' +
      (sent ? '<div><span>طلبات اتبعتت قبل كده في الجلسة</span><b>' + L.formatEgp(sent) + ' ج.م</b></div>' : '') +
      '<div class="cart-grand"><span>إجمالي فاتورتك</span><b>' + L.formatEgp(grand) + ' ج.م</b></div>' +
      '</div>';

    var note = sheet.querySelector('.cart-sheet-note');
    note.textContent = adapter.note || '';
    note.hidden = !adapter.note;
    sheet.querySelector('.cart-send').disabled = !lines.length;
  }

  // Re-renders the sheet and puts the focus back on the same control, so keyboard users are not dropped.
  function renderSheetKeepingFocus() {
    var active = doc.activeElement;
    var inside = active && sheet.contains(active);
    var act = inside ? active.getAttribute('data-act') : null;
    var id = inside ? active.getAttribute('data-id') : null;
    renderSheet();
    if (!inside) return;
    var buttons = sheet.querySelectorAll('[data-act]');
    for (var i = 0; i < buttons.length; i++) {
      if (buttons[i].getAttribute('data-act') === act && buttons[i].getAttribute('data-id') === id && !buttons[i].disabled) {
        buttons[i].focus();
        return;
      }
    }
    sheet.querySelector('.cart-close').focus();
  }

  // Watch the bottom bar so the button follows it when its height changes (text wrapping, fonts, re-render).
  var ro = root.ResizeObserver ? new root.ResizeObserver(function () { fit(); }) : null;
  var watched = null;
  function watchAnchor(bar) {
    if (!ro || bar === watched) return;
    if (watched) ro.unobserve(watched);
    if (bar) ro.observe(bar);
    watched = bar || null;
  }

  // Fills the notice in the bottom bar. Text only, never a price (see L.hintState).
  function renderHint(totals, sentCount) {
    var el = doc.getElementById('cartHint');
    if (!el) return;
    var state = L.hintState(totals.count, sentCount);
    el.textContent = state.text;
    el.hidden = !state.show;
  }

  function refresh() {
    if (!adapter) return;
    ensureDom();
    watchAnchor(adapter.anchor ? adapter.anchor() : null);
    fit();
    var lines = adapter.lines() || [];
    var totals = L.totals(lines);
    var sent = adapter.sent();
    var visible = adapter.visible();
    wrap.hidden = !visible;
    if (!visible && isOpen) close();
    renderFab(totals, sent);
    renderHint(totals, adapter.sentCount ? adapter.sentCount() : null);
    if (isOpen) renderSheetKeepingFocus();
  }

  function openSheet() {
    if (!adapter || wrap.hidden || isOpen) return;
    ensureDom();
    isOpen = true;
    renderSheet();
    sheet.hidden = false;
    var page = pageRoot();
    if (page) { page.inert = true; page.setAttribute('aria-hidden', 'true'); }
    wrap.inert = true;
    fab.setAttribute('aria-expanded', 'true');
    sheet.querySelector('.cart-close').focus();
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    sheet.hidden = true;
    var page = pageRoot();
    if (page) { page.inert = false; page.removeAttribute('aria-hidden'); }
    wrap.inert = false;
    fab.setAttribute('aria-expanded', 'false');
    if (!wrap.hidden) fab.focus();
  }

  function setStatus(text) {
    if (!sheet) return;
    sheet.querySelector('.cart-sheet-status').textContent = text || '';
  }

  function onSheetClick(e) {
    var target = e.target;
    var button = target && target.closest ? target.closest('[data-act]') : null;
    if (!button || !adapter) return;
    var act = button.getAttribute('data-act');
    var id = button.getAttribute('data-id');
    if (act === 'close') close();
    else if (act === 'inc') { adapter.step(id, 1); refresh(); }
    else if (act === 'dec') { adapter.step(id, -1); refresh(); }
    else if (act === 'rm') { adapter.remove(id); refresh(); }
    else if (act === 'send' && !button.disabled) adapter.send();
  }

  function onSheetKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    if (e.key !== 'Tab') return;
    var items = sheet.querySelectorAll('.cart-sheet-panel button:not([disabled])');
    if (!items.length) return;
    var first = items[0], last = items[items.length - 1];
    var active = doc.activeElement;
    if (e.shiftKey && (active === first || !sheet.contains(active))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || !sheet.contains(active))) {
      e.preventDefault();
      first.focus();
    }
  }

  function mount(nextAdapter) {
    adapter = nextAdapter;
    ensureDom();
    refresh();
  }

  function unmount() {
    close();
    adapter = null;
    watchAnchor(null);
    if (wrap) wrap.hidden = true;
  }

  root.SkyownCartUI = {
    mount: mount,
    refresh: refresh,
    unmount: unmount,
    close: close,
    status: setStatus
  };
})(typeof window !== 'undefined' ? window : globalThis);
