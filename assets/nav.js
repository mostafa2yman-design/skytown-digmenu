// SKYOWN back button for staff screens (assets/nav.js).
// Adds a "رجوع للإدارة" button to the top bar of kitchen, waiter, tables and QR print screens.
// Those pages mark <body data-staff> (the QR print page is marked by data-page="print" and is staff-only too).
// The customer menu (index.html) gets the button only when the link came from the management
// screen (?from=manager), so customers never see it by default.
// The screens redraw their top bar every few seconds, so an observer adds the button again after each redraw.
(function () {
  'use strict';

  var body = document.body;
  var root = document.getElementById('root');
  if (!body || !root) return;

  var fromManager = new URLSearchParams(location.search).get('from') === 'manager';
  var staffPage = body.hasAttribute('data-staff') || body.getAttribute('data-page') === 'print';
  if (!staffPage && !fromManager) return;

  function ensureBackButton() {
    var bar = root.querySelector('.top, .print-toolbar');
    if (!bar || bar.querySelector('.back-to-manager')) return;
    var link = document.createElement('a');
    link.className = 'back-to-manager no-print';
    link.href = 'manager.html';
    link.textContent = 'رجوع للإدارة';
    bar.appendChild(link);
  }

  ensureBackButton();
  new MutationObserver(ensureBackButton).observe(root, { childList: true, subtree: true });
}());
