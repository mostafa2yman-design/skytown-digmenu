// SKYOWN staff and permissions helpers (no DOM, no network).
// Exposes window.SkyownStaffAdmin. Used by staff-admin.html (assets/staff-admin.js) and tests/.
// The server (server/db/008_staff_admin.sql) checks everything again. These checks only give
// the owner a clear Arabic message before a request is sent.
(function (root) {
  'use strict';

  var NAME_MAX = 60;     // staff_link_user: display name limit
  var EMAIL_MAX = 254;   // staff_link_user: email limit

  var ROLES = ['owner', 'manager', 'kitchen', 'floor'];
  var ROLE_LABELS = { owner: 'مالك', manager: 'مدير', kitchen: 'المطبخ', floor: 'الصالة (ويتر)' };
  var ROLE_DESCRIPTIONS = {
    owner: 'كل حاجة: الطلبات، الطاولات، المنيو، والموظفين والصلاحيات.',
    manager: 'الطلبات، الطاولات، وتعديل المنيو. ما يقدرش يضيف موظفين ولا يغيّر صلاحياتهم.',
    kitchen: 'شاشة المطبخ بس. يشوف الطلبات ويغيّر حالتها. ما يقدرش يعدّل المنيو.',
    floor: 'شاشة الويتر بس. يفتح الطاولات ويسجّل الطلبات. ما يقدرش يعدّل المنيو.'
  };

  var SETUP_CODES = { '42883': true, 'PGRST202': true, '42703': true, 'PGRST204': true };
  var SETUP_TEXT = 'صفحة المستخدمين محتاجة تحديث في قاعدة البيانات. شغّل ملف 008 في Supabase الأول، وبعدين حدّث الصفحة.';

  var ADD_HOWTO = 'اعمل الحساب من Supabase: Authentication ← Users ← Add user (فعّل Auto Confirm)، وبعدين اكتب الإيميل هنا واختار الدور.';

  function trim(s) {
    return String(s == null ? '' : s).replace(/^\s+|\s+$/g, '');
  }

  function isRole(role) {
    return ROLES.indexOf(role) !== -1;
  }

  function roleLabel(role) {
    return ROLE_LABELS[role] || 'موظف';
  }

  function roleDescription(role) {
    return ROLE_DESCRIPTIONS[role] || '';
  }

  function isOwner(role) {
    return role === 'owner';
  }

  // Returns { ok, value, error }. The value is lower case and trimmed, like the server stores it.
  function checkEmail(raw) {
    var v = trim(raw).toLowerCase();
    if (!v) return { ok: false, error: 'اكتب الإيميل بتاع الحساب.' };
    if (v.length > EMAIL_MAX) return { ok: false, error: 'الإيميل طويل أوي.' };
    if (/\s/.test(v) || !/^[^@]+@[^@]+\.[^@]+$/.test(v)) {
      return { ok: false, error: 'الإيميل مش مكتوب صح. زي: name@example.com' };
    }
    return { ok: true, value: v };
  }

  // Returns { ok, value, error }. Spaces at the ends are removed.
  function checkName(raw) {
    var v = trim(raw);
    if (!v) return { ok: false, error: 'اكتب اسم الموظف.' };
    if (v.length > NAME_MAX) return { ok: false, error: 'الاسم طويل أوي. الحد الأقصى ' + NAME_MAX + ' حرف.' };
    return { ok: true, value: v };
  }

  function checkRole(role) {
    if (!isRole(role)) return { ok: false, error: 'اختار الدور الأول.' };
    return { ok: true, value: role };
  }

  // Checks the whole "add user" form. Returns { ok, errors, args }.
  function checkNewStaff(form) {
    var e = checkEmail(form && form.email);
    var n = checkName(form && form.name);
    var r = checkRole(form && form.role);
    var errors = {};
    if (!e.ok) errors.email = e.error;
    if (!n.ok) errors.name = n.error;
    if (!r.ok) errors.role = r.error;
    if (Object.keys(errors).length) return { ok: false, errors: errors, args: null };
    return { ok: true, errors: {}, args: { p_email: e.value, p_name: n.value, p_role: r.value } };
  }

  // A row is "me" when the server says so (is_self), or when the id matches.
  function isSelf(row) {
    return !!(row && row.is_self);
  }

  // Changing your own role or switching off your own account is never allowed.
  function canChangeRole(row) {
    return !!row && !isSelf(row);
  }

  function canDeactivate(row) {
    return !!row && !isSelf(row) && row.is_active !== false;
  }

  function canReactivate(row) {
    return !!row && !isSelf(row) && row.is_active === false;
  }

  function statusLabel(row) {
    return row && row.is_active === false ? 'موقوف' : 'مفعّل';
  }

  function sortStaff(list) {
    return (list || []).slice().sort(function (a, b) {
      var oa = a.role === 'owner' ? 0 : 1;
      var ob = b.role === 'owner' ? 0 : 1;
      if (oa !== ob) return oa - ob;
      return String(a.display_name || '').localeCompare(String(b.display_name || ''), 'ar');
    });
  }

  function errorText(err) {
    var status = err && err.status;
    var code = String((err && err.code) || '');
    if (status === 0 || code === 'network' || code === 'not_configured') {
      return 'مفيش اتصال بالإنترنت دلوقتي. جرب تاني.';
    }
    if (status === 401) return 'انتهت الجلسة. سجّل دخول تاني.';
    if (SETUP_CODES[code]) return SETUP_TEXT;
    if (code === '42501' || status === 403) {
      return 'الصفحة دي للمالك بس. المدير ما يقدرش يضيف موظفين ولا يغيّر صلاحياتهم.';
    }
    if (code === 'SA001') {
      return 'الحساب ده مش موجود في Supabase. اعمله الأول من Authentication ← Users ← Add user، وبعدين ارجع هنا.';
    }
    if (code === 'SA002') {
      return 'مينفعش. لازم يفضل مالك مفعّل واحد على الأقل في المطعم.';
    }
    if (code === 'SA003') {
      return 'مينفعش تغيّر دورك إنت ولا توقف حسابك. اطلب من مالك تاني يعمل ده.';
    }
    if (code === 'SA004') {
      return 'الحساب ده مربوط بمطعم تاني. كلّم اللي جهز الموقع.';
    }
    if (code === 'P0002') return 'الموظف ده مش موجود دلوقتي. حدّث الصفحة وجرب تاني.';
    if (code === '22023' || code === '22003' || code === '22P02') {
      return 'البيانات دي مش مقبولة. راجع الإيميل والاسم والدور وجرب تاني.';
    }
    return 'حصلت مشكلة، جرب تاني.';
  }

  root.SkyownStaffAdmin = {
    ROLES: ROLES,
    ROLE_LABELS: ROLE_LABELS,
    SETUP_TEXT: SETUP_TEXT,
    ADD_HOWTO: ADD_HOWTO,
    isRole: isRole,
    roleLabel: roleLabel,
    roleDescription: roleDescription,
    isOwner: isOwner,
    checkEmail: checkEmail,
    checkName: checkName,
    checkRole: checkRole,
    checkNewStaff: checkNewStaff,
    isSelf: isSelf,
    canChangeRole: canChangeRole,
    canDeactivate: canDeactivate,
    canReactivate: canReactivate,
    statusLabel: statusLabel,
    sortStaff: sortStaff,
    errorText: errorText
  };
})(typeof window !== 'undefined' ? window : globalThis);
