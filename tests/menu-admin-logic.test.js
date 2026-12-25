// Unit tests for assets/menu-admin-logic.js and the menu editor page wiring.
// Run with: node --test tests/menu-admin-logic.test.js
// No network: the browser file is loaded in a vm sandbox.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const LOGIC = path.join(ROOT, 'assets', 'menu-admin-logic.js');
const PAGE = path.join(ROOT, 'menu-admin.html');

function load() {
  const sandbox = { window: {}, console };
  vm.runInNewContext(fs.readFileSync(LOGIC, 'utf8'), sandbox, { filename: LOGIC });
  return sandbox.window.SkyownMenuAdmin;
}

// Cross-realm arrays and objects from the vm sandbox: compare through JSON.
function same(actual, expected) {
  assert.deepStrictEqual(JSON.parse(JSON.stringify(actual)), expected);
}

const M = load();

test('parsePrice accepts whole numbers, decimals, comma and Arabic digits', () => {
  same(M.parsePrice('45'), { ok: true, value: 45 });
  same(M.parsePrice(' 45.5 '), { ok: true, value: 45.5 });
  same(M.parsePrice('45.75'), { ok: true, value: 45.75 });
  same(M.parsePrice('0'), { ok: true, value: 0 });
  same(M.parsePrice('0.5'), { ok: true, value: 0.5 });
  same(M.parsePrice('45,5'), { ok: true, value: 45.5 });
  same(M.parsePrice('٤٥٫٥'), { ok: true, value: 45.5 });
  same(M.parsePrice('99999.99'), { ok: true, value: 99999.99 });
});

test('parsePrice rejects empty, negative, bad format, too many decimals and too big', () => {
  same(M.parsePrice(''), { ok: false, reason: 'empty' });
  same(M.parsePrice('   '), { ok: false, reason: 'empty' });
  same(M.parsePrice('-5'), { ok: false, reason: 'negative' });
  same(M.parsePrice('abc'), { ok: false, reason: 'format' });
  same(M.parsePrice('12a'), { ok: false, reason: 'format' });
  same(M.parsePrice('5.'), { ok: false, reason: 'format' });
  same(M.parsePrice('1e3'), { ok: false, reason: 'format' });
  same(M.parsePrice('+5'), { ok: false, reason: 'format' });
  same(M.parsePrice('10.555'), { ok: false, reason: 'decimals' });
  same(M.parsePrice('100000'), { ok: false, reason: 'too_big' });
});

test('every price reason has an Arabic message', () => {
  ['empty', 'format', 'negative', 'decimals', 'too_big'].forEach((r) => {
    const text = M.priceErrorText(r);
    assert.ok(text.length > 5);
    assert.match(text, /[؀-ۿ]/);
  });
});

test('priceLabel and priceInputValue drop trailing zeros', () => {
  assert.equal(M.priceLabel(45), '45 ج.م');
  assert.equal(M.priceLabel(45.5), '45.5 ج.م');
  assert.equal(M.priceInputValue(45.5), '45.5');
  assert.equal(M.priceInputValue(null), '');
  assert.equal(M.isSamePrice(45.5, 45.50), true);
  assert.equal(M.isSamePrice(45.5, 45.51), false);
});

test('checkNewItem builds RPC arguments and keeps the description optional', () => {
  const ok = M.checkNewItem({
    category_id: ' c1 ', name_ar: '  برجر   لحم ', name_en: '', price: '85', description_ar: ' '
  });
  assert.equal(ok.ok, true);
  same(ok.args, {
    p_category_id: 'c1',
    p_name_ar: 'برجر لحم',
    p_name_en: '',
    p_price_egp: 85,
    p_description_ar: null
  });
  const withDesc = M.checkNewItem({ category_id: 'c1', name_ar: 'سلطة', price: '20.5', description_ar: 'طازة' });
  assert.equal(withDesc.args.p_description_ar, 'طازة');
  assert.equal(withDesc.args.p_price_egp, 20.5);
});

test('checkNewItem names the field and gives an Arabic message for each mistake', () => {
  const base = { category_id: 'c1', name_ar: 'سلطة', price: '20' };
  const cases = [
    [{ ...base, category_id: '' }, 'category'],
    [{ ...base, name_ar: '   ' }, 'name'],
    [{ ...base, name_ar: 'س'.repeat(121) }, 'name'],
    [{ ...base, name_en: 'a'.repeat(121) }, 'name_en'],
    [{ ...base, description_ar: 'و'.repeat(501) }, 'description'],
    [{ ...base, price: '' }, 'price'],
    [{ ...base, price: '-1' }, 'price'],
    [{ ...base, price: '1.234' }, 'price']
  ];
  cases.forEach(([input, field]) => {
    const r = M.checkNewItem(input);
    assert.equal(r.ok, false, field);
    assert.equal(r.field, field);
    assert.match(r.message, /[؀-ۿ]/);
  });
  assert.equal(M.checkNewItem({ ...base, name_ar: 'س'.repeat(120) }).ok, true);
  assert.equal(M.checkNewItem({ ...base, description_ar: 'و'.repeat(500) }).ok, true);
});

test('errorText maps database codes to Arabic and never returns raw text', () => {
  const net = M.errorText({ status: 0, code: 'network', reason: 'Failed to fetch' });
  assert.equal(net, 'مفيش اتصال بالإنترنت دلوقتي. جرب تاني.');
  assert.equal(M.errorText({ status: 401 }), 'انتهت الجلسة. سجّل دخول تاني.');
  assert.match(M.errorText({ status: 403, code: '42501' }), /المالك|المدير/);
  assert.match(M.errorText({ status: 400, code: '42501' }), /المالك|المدير/);
  assert.equal(M.errorText({ status: 400, code: 'P0002', reason: 'Menu item not found' }).includes('not found'), false);
  assert.match(M.errorText({ status: 400, code: 'P0002' }), /مش موجود/);
  assert.match(M.errorText({ status: 400, code: 'P0001' }), /اتمسح/);
  assert.match(M.errorText({ status: 400, code: '22023' }), /مش مقبولة/);
  assert.equal(M.errorText({ status: 500, code: 'XX000', reason: 'secret detail' }), 'حصلت مشكلة، جرب تاني.');
});

test('only owner and manager can configure, and roles have Arabic labels', () => {
  assert.equal(M.canConfigure('owner'), true);
  assert.equal(M.canConfigure('manager'), true);
  assert.equal(M.canConfigure('kitchen'), false);
  assert.equal(M.canConfigure('floor'), false);
  assert.equal(M.canConfigure(undefined), false);
  assert.equal(M.roleLabel('manager'), 'مدير');
  assert.equal(M.roleLabel('weird'), 'موظف');
});

test('a missing 007 setup gives the clear setup message', () => {
  assert.equal(M.errorText({ status: 400, code: '42703' }), M.SETUP_TEXT);
  assert.equal(M.errorText({ status: 404, code: 'PGRST202' }), M.SETUP_TEXT);
  assert.equal(M.errorText({ status: 400, code: '42883' }), M.SETUP_TEXT);
  assert.match(M.SETUP_TEXT, /007/);
});

// A small menu: two categories, out-of-order sort, one deleted item, one unavailable item.
function sampleMenu() {
  return [
    {
      id: 'cat-b', name_ar: 'المشروبات', name_en: 'Drinks', sort_order: 2, is_active: true,
      menu_items: [
        { id: 'd1', name_ar: 'عصير مانجو', name_en: 'Mango juice', price_egp: 30, description_ar: '', sort_order: 1, is_available: true, deleted_at: null },
        { id: 'd2', name_ar: 'شاي', name_en: 'Tea', price_egp: 10, description_ar: 'شاي أحمر', sort_order: 2, is_available: false, deleted_at: null },
        { id: 'd3', name_ar: 'قديم', name_en: 'Old', price_egp: 5, description_ar: '', sort_order: 3, is_available: false, deleted_at: '2026-12-01T00:00:00Z' }
      ]
    },
    {
      id: 'cat-a', name_ar: 'المشويات', name_en: 'Grill', sort_order: 1, is_active: true,
      menu_items: [
        { id: 'g2', name_ar: 'كفتة', name_en: 'Kofta', price_egp: 90, description_ar: 'لحم مفروم', sort_order: 2, is_available: true, deleted_at: null },
        { id: 'g1', name_ar: 'كباب', name_en: 'Kebab', price_egp: 120, description_ar: '', sort_order: 1, is_available: true, deleted_at: null },
        { id: 'g3', name_ar: 'فرخة مشوية', name_en: 'Grilled chicken', price_egp: 75, description_ar: 'بالثوم', sort_order: 3, is_available: true, deleted_at: null }
      ]
    },
    {
      id: 'cat-old', name_ar: 'قسم مقفول', name_en: 'Closed', sort_order: 3, is_active: false,
      menu_items: [{ id: 'x1', name_ar: 'صنف', name_en: '', price_egp: 1, sort_order: 1, is_available: true, deleted_at: null }]
    }
  ];
}

test('buildSections orders categories and items, leaves out deleted and inactive ones', () => {
  const sections = M.buildSections(sampleMenu(), '');
  same(sections.map((s) => s.id), ['cat-a', 'cat-b']);
  same(sections[0].items.map((i) => i.id), ['g1', 'g2', 'g3']);
  same(sections[1].items.map((i) => i.id), ['d1', 'd2']);
  same(sections[1].total, 2);
  same(sections[1].unavailable, 1);
  assert.equal(sections[0].searching, false);
});

test('buildSections search matches item name, English name, description and category', () => {
  const byName = M.buildSections(sampleMenu(), 'كباب');
  same(byName.map((s) => s.id), ['cat-a']);
  same(byName[0].items.map((i) => i.id), ['g1']);

  const byEnglish = M.buildSections(sampleMenu(), 'tea');
  same(byEnglish[0].items.map((i) => i.id), ['d2']);

  const byDesc = M.buildSections(sampleMenu(), 'بالثوم');
  same(byDesc[0].items.map((i) => i.id), ['g3']);

  const byCategory = M.buildSections(sampleMenu(), 'المشروبات');
  same(byCategory[0].items.map((i) => i.id), ['d1', 'd2']);
});

test('buildSections search ignores spelling variants, case, and needs every word', () => {
  // أ / ا and ة / ه, and different case in English.
  same(M.buildSections(sampleMenu(), 'أكفتة').length, 0);
  same(M.buildSections(sampleMenu(), 'كفته')[0].items.map((i) => i.id), ['g2']);
  same(M.buildSections(sampleMenu(), 'MANGO')[0].items.map((i) => i.id), ['d1']);
  same(M.buildSections(sampleMenu(), 'فرخة ثوم').length, 1);
  same(M.buildSections(sampleMenu(), 'فرخة عصير').length, 0);
  same(M.buildSections(sampleMenu(), 'لا يوجد هذا الصنف').length, 0);
});

test('totals counts active categories and live items only', () => {
  same(M.totals(sampleMenu()), { categories: 2, items: 5, unavailable: 1 });
});

test('activeCategories lists active categories in order', () => {
  same(M.activeCategories(sampleMenu()), [
    { id: 'cat-a', name_ar: 'المشويات' },
    { id: 'cat-b', name_ar: 'المشروبات' }
  ]);
});

test('findItem, patchItem, removeItem and addItem change the loaded data', () => {
  const menu = sampleMenu();
  assert.equal(M.findItem(menu, 'g1').category.id, 'cat-a');
  assert.equal(M.findItem(menu, 'nope'), null);

  assert.equal(M.patchItem(menu, 'g1', { price_egp: 130, is_available: false }), true);
  assert.equal(M.findItem(menu, 'g1').item.price_egp, 130);
  assert.equal(M.patchItem(menu, 'nope', { price_egp: 1 }), false);

  assert.equal(M.removeItem(menu, 'g2'), true);
  assert.equal(M.findItem(menu, 'g2'), null);
  assert.equal(M.removeItem(menu, 'g2'), false);

  const added = { id: 'new1', name_ar: 'سلطة', name_en: 'سلطة', price_egp: 20, description_ar: null, sort_order: 9, is_available: true };
  assert.equal(M.addItem(menu, 'cat-b', added), true);
  same(M.findItem(menu, 'new1').category.id, 'cat-b');
  assert.equal(M.addItem(menu, 'missing', added), false);
});

test('menu-admin.html loads the scripts in order and has the page parts the screen needs', () => {
  const html = fs.readFileSync(PAGE, 'utf8');
  assert.match(html, /<html[^>]*dir="rtl"/);
  assert.match(html, /<body data-staff>/);
  assert.match(html, /<div id="root"><\/div>/);
  const order = [
    'assets/supabase-config.js',
    'assets/supabase-client.js',
    'assets/menu-admin-logic.js',
    'assets/menu-admin.js',
    'assets/nav.js'
  ].map((src) => {
    const i = html.indexOf(src);
    assert.ok(i >= 0, src + ' is loaded');
    return i;
  });
  const sorted = order.slice().sort((a, b) => a - b);
  assert.deepStrictEqual(order, sorted);
  assert.match(html, /assets\/menu-admin\.css/);
  assert.match(html, /assets\/nav\.css/);
});
