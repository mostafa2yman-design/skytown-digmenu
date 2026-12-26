// SKYOWN staff top-bar button decision (assets/nav-logic.js). Pure: no DOM, no network.
// Owner and manager get "رجوع للإدارة" (back to management, manager.html).
// Floor, kitchen and any other signed-in role get "تسجيل خروج" (sign out) on staff screens.
// Signed out, or role not known yet: no button. The customer menu never shows the management
// button unless the link came from management (?from=manager) and the role is owner or manager.
// Used by assets/nav.js and tests/nav-logic.test.js.
(function (root) {
  'use strict';

  var MANAGER_ROLES = ['owner', 'manager'];

  function isManagerRole(role) {
    return MANAGER_ROLES.indexOf(role) !== -1;
  }

  // input: { staffPage: bool, fromManager: bool, signedIn: bool, role: string or null }
  // returns 'manager', 'signout' or 'none'
  function navAction(input) {
    var i = input || {};
    if (!i.signedIn || !i.role) return 'none';
    if (isManagerRole(i.role)) {
      return (i.staffPage || i.fromManager) ? 'manager' : 'none';
    }
    return i.staffPage ? 'signout' : 'none';
  }

  // Label, link and action for each decision (null when there is no button).
  function buttonFor(action) {
    if (action === 'manager') return { kind: 'manager', label: 'رجوع للإدارة', href: 'manager.html' };
    if (action === 'signout') return { kind: 'signout', label: 'تسجيل خروج', act: 'logout' };
    return null;
  }

  var api = {
    MANAGER_ROLES: MANAGER_ROLES,
    isManagerRole: isManagerRole,
    navAction: navAction,
    buttonFor: buttonFor
  };

  if (typeof module === 'object' && module.exports) module.exports = api;
  root.SkyownNav = api;
})(typeof window !== 'undefined' ? window : globalThis);
