import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { inspectNaverNavigation } from '../extension/core/naver-navigation.js';
import { dom } from './helpers/dom.mjs';
const run = (document, request, path = '/save-pages/pc/detail-list/33333333333333333333333333333333') =>
  vm.runInNewContext(`(${inspectNaverNavigation.toString()})(request)`, { document, request, location: new URL('https://pages.map.naver.com' + path),
    getComputedStyle: node => node.computedStyle ?? { display: 'block', visibility: 'visible', opacity: '1', pointerEvents: 'auto' } });

test('sort and back actions target only observed list controls, never save/edit menus', () => {
  let sortClicks = 0, optionClicks = 0, backClicks = 0, saveClicks = 0;
  const sort = dom({ tag: 'button', cls: '_btn_filter_test_1', text: '최신순' }); sort.click = () => sortClicks++;
  const option = dom({ tag: 'button', text: '장소명순' }); option.click = () => optionClicks++;
  const back = dom({ tag: 'button', cls: '_view_all_list_btn_test_1', text: '전체 리스트 보기' }); back.click = () => backClicks++;
  const save = dom({ tag: 'button', text: '저장' }); save.click = () => saveClicks++;
  const document = dom({ children: [sort, option, back, save] });
  run(document, { action: 'sort-open' }); run(document, { action: 'sort-select' }); run(document, { action: 'all-lists' });
  assert.equal(sortClicks, 1); assert.equal(optionClicks, 1); assert.equal(backClicks, 1); assert.equal(saveClicks, 0);
  const missing = dom({ children: [sort] }); assert(run(missing, { action: 'sort-select' }).issue);
});

test('folder selection requires an exact known title and unique visible clickable container outside details', () => {
  let clicks = 0;
  const card = () => { const node = dom({ tag: 'li', attrs: { role: 'button' }, children: [dom({ tag: 'strong', text: 'cuisine' })] });
    node.click = () => clicks++; return node; };
  const document = dom({ children: [card()] });
  assert.equal(run(document, { action: 'peek' }, '/save-pages/pc/list').folders[0].name, 'cuisine');
  assert(!run(document, { action: 'select-folder', name: 'cuisine' }, '/save-pages/pc/list').issue); assert.equal(clicks, 1);
  assert(run(document, { action: 'select-folder', name: 'cuisine' }).issue); // never confuse a place with a folder
  assert(run(dom({ children: [card(), card()] }), { action: 'select-folder', name: 'cuisine' }, '/save-pages/pc/list').issue);
  assert.equal(clicks, 1);
});

test('an already name-sorted list can open its actual sort menu without closing an expanded menu', () => {
  let clicks = 0;
  const button = dom({ tag: 'button', cls: '_btn_filter_live_1', text: '장소명순', attrs: { 'aria-expanded': 'false' } });
  button.click = () => { clicks++; button.attrs['aria-expanded'] = 'true'; };
  const document = dom({ children: [button] });
  run(document, { action: 'sort-open' }); run(document, { action: 'sort-open' });
  assert.equal(clicks, 1);
});

test('diagnostic latest ordering requires the unique choice in an expanded real sort control', () => {
  let clicks = 0;
  const current = dom({ tag: 'button', cls: '_btn_filter_live_1', text: '장소명순', attrs: { 'aria-expanded': 'true' } });
  const latest = () => { const node = dom({ tag: 'button', cls: '_clickable_live_1', text: '최신순' }); node.click = () => clicks++; return node; };
  assert(!run(dom({ children: [current, latest()] }), { action: 'sort-latest' }).issue);
  assert.equal(clicks, 1);
  assert(run(dom({ children: [current, latest(), latest()] }), { action: 'sort-latest' }).issue);
  current.attrs['aria-expanded'] = 'false';
  assert(run(dom({ children: [current, latest()] }), { action: 'sort-latest' }).issue);
  assert.equal(clicks, 1);
});

test('actual all-list span titles select only the folder title button, excluding menus and unrelated headings', () => {
  let selected = 0, menuClicks = 0;
  const folder = (name, changed = false) => {
    const button = dom({ tag: 'button', cls: '_clickable_480c4_1 _list_item_1ud9p_57', children: [
      dom({ cls: '_info_area_1ud9p_105', children: [dom({ cls: '_name_wrap_1ud9p_109', children: [
        dom({ tag: 'span', cls: changed ? '_changed_name_1' : '_name_1ud9p_109', text: name })] })] })] });
    button.click = () => selected++;
    const menu = dom({ tag: 'button', cls: '_three_dots_btn_wso0d_1', children: [dom({ tag: 'span', text: name })] });
    menu.click = () => menuClicks++;
    return dom({ tag: 'li', cls: '_folder_list_item_1ud9p_45', children: [button, dom({ children: [menu] })] });
  };
  const body = (...items) => dom({ children: [dom({ tag: 'h2', text: 'cafeteria' }),
    dom({ tag: 'ul', cls: '_folder_list_1ud9p_14 _at_pc_1ud9p_187', children: items })] });
  const document = body(folder('cafeteria'), folder('bar'), folder('다른 목록'));
  const observed = run(document, { action: 'peek' }, '/save-pages/pc/all-list');
  assert.deepEqual(Array.from(observed.folders, item => item.name), ['cafeteria', 'bar']);
  assert(!run(document, { action: 'select-folder', name: 'cafeteria' }, '/save-pages/pc/all-list').issue);
  assert.equal(selected, 1); assert.equal(menuClicks, 0);
  assert(run(body(folder('bar'), folder('bar')), { action: 'select-folder', name: 'bar' }, '/save-pages/pc/all-list').issue);
  assert(run(body(folder('cafeteria', true)), { action: 'select-folder', name: 'cafeteria' }, '/save-pages/pc/all-list').issue);
  assert.equal(selected, 1);
});

test('unavailable-place notice acknowledgment targets only the exact observed informational popup', () => {
  let acknowledgments = 0, unrelatedClicks = 0;
  const notice = (message = '폐업했거나 정보가 없는 장소입니다.') => {
    const button = dom({ tag: 'button', cls: '_popup_button_dqu79_86', text: '확인' });
    button.click = () => acknowledgments++;
    return dom({ cls: '_popup_dqu79_1', children: [
      dom({ cls: '_unvailable_popup_content_hrpj3_27', text: message }), button] });
  };
  const unrelated = dom({ tag: 'button', cls: '_popup_button_other_1', text: '확인' }); unrelated.click = () => unrelatedClicks++;
  assert(run(dom({ children: [notice(), unrelated] }), { action: 'dismiss-unavailable' }).unavailableNoticeDismissed);
  assert.equal(acknowledgments, 1); assert.equal(unrelatedClicks, 0);
  assert(run(dom({ children: [notice('삭제하시겠습니까?')] }), { action: 'dismiss-unavailable' }).issue);
  assert(run(dom({ children: [notice(), notice()] }), { action: 'dismiss-unavailable' }).issue);
  const closed = notice(); closed.computedStyle = { opacity: '0', visibility: 'hidden' };
  assert.equal(run(dom({ children: [closed] }), { action: 'peek' }).unavailableNotice, null);
  assert(run(dom({ children: [closed] }), { action: 'dismiss-unavailable' }).issue);
  assert.equal(acknowledgments, 1);
});
