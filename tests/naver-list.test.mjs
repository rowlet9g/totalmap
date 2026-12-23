import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { inspectNaverSavedList } from '../extension/core/naver-list.js';
import { dom } from './helpers/dom.mjs';
const folder = '33333333333333333333333333333333';
const span = (text, cls = '') => dom({ tag: 'span', cls, text });

function fixture({ filter = '전체', count = '2개', renamed = false, duplicate = false, noAddress = false } = {}) {
  let cardClicks = 0, menuClicks = 0;
  const card = name => {
    const menu = dom({ tag: 'button', cls: '_three_dots_btn_wso0d_1', children: [span('메뉴', '_blind_1n1yc_1')] });
    menu.click = () => menuClicks++;
    const result = dom({ tag: 'li', cls: '_place_info_card_mrlmv_1', attrs: { role: 'button' }, children: [
      dom({ tag: 'strong', cls: renamed ? '_changed_title_1' : '_main_title_mrlmv_60', children: [span(name), span(name, '_blind_1n1yc_1')] }),
      dom({ cls: '_place_info_area_mrlmv_77', children: [span('영업 중', '_place_info_item_mrlmv_84'),
        ...(noAddress ? [] : [span('경기도 안양시 동안구 관양동 1485-13 1층', '_place_info_item_mrlmv_84')])] }),
      dom({ cls: '_user_note_1', text: 'PRIVATE MEMO MUST NOT BE READ' }), menu,
    ] });
    result.click = () => cardClicks++; result.scrollIntoView = () => {};
    return result;
  };
  const cards = [card('표본 식당'), card(duplicate ? '표본 식당' : '다른 식당')];
  const scroll = dom({ cls: '_scroll_container_1xkz0_90', children: [
    dom({ tag: 'ul', cls: '_place_card_list_hrpj3_18', children: cards })] });
  Object.assign(scroll, { scrollTop: 0, scrollHeight: 1200, clientHeight: 400 });
  scroll.overflowY = 'auto';
  const body = dom({ tag: 'body', children: [dom({ tag: 'h1', cls: '_list_title_1dg26_44', text: 'cuisine' }),
    dom({ cls: '_list_info_item_1dg26_101', children: [span('저장된 장소 수', '_blind_1n1yc_1'), span(count)] }),
    dom({ tag: 'button', cls: '_btn_category_1tqun_85 _is_selected_1tqun_95', children: [span(filter)] }),
    dom({ tag: 'button', cls: '_btn_filter_4jmzc_83', text: '최신순' }), scroll,
    dom({ tag: 'h1', cls: 'unrelated-title', text: '추천 장소' }),
  ] });
  return { body, scroll, cards, counts: () => ({ cardClicks, menuClicks }) };
}
function probe(body, request = {}, url = `https://pages.map.naver.com/save-pages/pc/detail-list/${folder}?excluded=private`) {
  return vm.runInNewContext(`(${inspectNaverSavedList.toString()})(request)`, { document: body, location: new URL(url), request,
    getComputedStyle: node => ({ overflowY: node.overflowY ?? 'visible', ...node.computedStyle }) });
}

test('a full-height wrapper cannot hide the actual document scrollbar', () => {
  const { body, scroll } = fixture();
  scroll.clientHeight = scroll.scrollHeight; scroll.overflowY = 'visible';
  const root = dom({ tag: 'html', children: [body] });
  Object.assign(root, { scrollTop: 0, scrollHeight: 2400, clientHeight: 400 });
  root.scrollingElement = root;
  const view = probe(root); assert.equal(view.scroll.owner.kind, 'document'); assert.equal(view.scroll.atEnd, false);
  probe(root, { action: 'advance', expected: view.list }); assert.equal(root.scrollTop, 280);
  assert.equal(scroll.scrollTop, 0);
});

test('the nearest scrolling ancestor wins over wrapper names and unrelated page scrollbars', () => {
  const { body, scroll } = fixture(); const list = scroll.children[0];
  const inner = dom({ cls: 'actual_scroll_parent', children: [list] });
  Object.assign(inner, { scrollTop: 0, scrollHeight: 1200, clientHeight: 300, overflowY: 'auto' });
  scroll.children[0] = inner; inner.parentElement = scroll;
  const view = probe(body); assert.equal(view.scroll.owner.classes, 'actual_scroll_parent');
  probe(body, { action: 'advance', expected: view.list }); assert.equal(inner.scrollTop, 210); assert.equal(scroll.scrollTop, 0);
});

test('a loading retry leaves and re-enters the bottom on the same real scroll owner', () => {
  const { body, scroll } = fixture(); const view = probe(body);
  probe(body, { action: 'bottom', expected: view.list }); assert.equal(scroll.scrollTop, 800);
  const nudge = probe(body, { action: 'load-more', expected: view.list }); assert.equal(scroll.scrollTop, 300);
  assert.equal(nudge.scroll.before.top, 800); assert.equal(nudge.scroll.requestedTop, 300);
  const end = probe(body, { action: 'bottom', expected: view.list }); assert.equal(end.scroll.atEnd, true);
});

test('observed saved-list structure yields folder, count and locators but no guessed IDs or notes', () => {
  const { body } = fixture(); const result = probe(body);
  assert.equal(result.list.id, folder); assert.equal(result.list.name, 'cuisine'); assert.equal(result.list.expectedCount, 2);
  assert.equal(result.cards[0].name, '표본 식당'); assert.equal(result.cards.length, 2);
  assert.equal(result.cards[0].placeId, undefined);
  assert(!JSON.stringify(result).includes('PRIVATE')); assert(!JSON.stringify(result).includes('excluded'));
  assert.equal(probe(body, {}, 'https://map.naver.com/p/favorite'), null);
});

test('card selection guards index, locator, folder/count/sort and never clicks menu controls', () => {
  const { body, counts } = fixture(); const view = probe(body);
  assert(!probe(body, { action: 'click', expected: view.list, card: view.cards[0] }).issue);
  assert.deepEqual(counts(), { cardClicks: 1, menuClicks: 0 });
  for (const request of [
    { action: 'click', expected: { ...view.list, id: 'different' }, card: view.cards[0] },
    { action: 'click', expected: { ...view.list, expectedCount: 3 }, card: view.cards[0] },
    { action: 'click', expected: { ...view.list, sort: '이름순' }, card: view.cards[0] },
    { action: 'click', expected: view.list, card: { ...view.cards[0], index: 1 } },
  ]) assert(probe(body, request).issue);
  assert.deepEqual(counts(), { cardClicks: 1, menuClicks: 0 });
});

test('wrong filters and unknown counts remain fatal list errors', () => {
  for (const options of [{ filter: '음식점' }, { count: '불명' }])
    assert(probe(fixture(options).body).issue, JSON.stringify(options));
});

test('list addresses can be absent while safe names remain available for detail reading', () => {
  const { body, counts } = fixture({ noAddress: true }); const view = probe(body);
  assert(!view.issue); assert.equal(view.cards.length, 2);
  assert(view.cards.every(card => card.name && !card.issue && card.listedAddress === ''));
  probe(body, { action: 'click', expected: view.list, card: view.cards[1] });
  assert.equal(counts().cardClicks, 1); assert(!JSON.stringify(view).includes('PRIVATE'));
});

test('one unreadable title cannot prevent scrolling or selecting another card', () => {
  const { body, cards, scroll, counts } = fixture();
  cards[0].children[0] = dom({ tag: 'strong', cls: '_changed_title_1', text: '구조 변경' });
  const view = probe(body); assert(!view.issue); assert.equal(view.cards[0].issueCode, 'CARD_NAME_UNAVAILABLE');
  assert.equal(view.cards[0].key, null); assert.equal(view.cards[0].diagnostic.titleCount, 0);
  assert(!view.cards[1].issue); assert(!JSON.stringify(view).includes('PRIVATE'));
  assert(probe(body, { action: 'click', expected: view.list, card: view.cards[0] }).issue);
  assert(!probe(body, { action: 'click', expected: view.list, card: view.cards[1] }).issue);
  probe(body, { action: 'advance', expected: view.list }); assert.equal(scroll.scrollTop, 280);
  assert.deepEqual(counts(), { cardClicks: 1, menuClicks: 0 });
});

test('direct text in the known title field works without reading blind text or notes', () => {
  const { body, cards } = fixture();
  cards[0].children[0] = dom({ tag: 'strong', cls: '_main_title_test_1', text: '직접 제목 식당',
    children: [span('접근성 제목', '_blind_test_1')] });
  const view = probe(body); assert(!view.issue); assert.equal(view.cards[0].name, '직접 제목 식당');
  assert(!JSON.stringify(view).includes('접근성 제목')); assert(!JSON.stringify(view).includes('PRIVATE'));
});

test('duplicate navigation locators are held individually without guessing place IDs', () => {
  const { body, counts } = fixture({ duplicate: true }); const view = probe(body);
  assert(!view.issue); assert(view.cards.every(card => card.issueCode === 'CARD_LOCATOR_AMBIGUOUS' && card.key === null));
  assert.notEqual(view.cards[0].issueKey, view.cards[1].issueKey);
  assert(probe(body, { action: 'click', expected: view.list, card: view.cards[0] }).issue);
  assert.equal(counts().cardClicks, 0);
});

test('empty aria-hidden visual titles use one scoped accessibility name, never notes or ambiguous labels', () => {
  const { body, cards } = fixture();
  const title = dom({ tag: 'strong', cls: '_main_title_live_1', children: [
    dom({ tag: 'span', attrs: { 'aria-hidden': 'true' } }), span('3x', '_blind_live_1'),
  ] });
  cards[0].children[0] = title;
  const view = probe(body);
  assert.equal(view.cards[0].name, '3x'); assert(!view.cards[0].issue);
  assert(!JSON.stringify(view).includes('PRIVATE'));
  title.children.push(span('다른 이름', '_blind_live_2'));
  assert.equal(probe(body).cards[0].issueCode, 'CARD_NAME_UNAVAILABLE');
  title.children.pop();
  cards[0].children[0] = dom({ tag: 'strong', cls: '_main_title_live_1', children: [
    dom({ tag: 'span' }), span('3x', '_blind_live_1'),
  ] });
  assert.equal(probe(body).cards[0].issueCode, 'CARD_NAME_UNAVAILABLE');
});

test('scrolling is bounded to the saved-list container and rewind starts from its top', () => {
  const { body, scroll } = fixture(); const first = probe(body);
  probe(body, { action: 'advance', expected: first.list }); assert.equal(scroll.scrollTop, 280);
  for (let i = 0; i < 10; i++) probe(body, { action: 'advance', expected: first.list });
  assert.equal(scroll.scrollTop, 800); assert.equal(probe(body).scroll.atEnd, true);
  probe(body, { action: 'rewind', expected: first.list }); assert.equal(scroll.scrollTop, 0);
});

test('an observed unavailable-place popup stops capture and scrolling instead of being ignored', () => {
  const { body, counts, scroll } = fixture();
  body.children.push(dom({ cls: '_unvailable_popup_content_hrpj3_27', text: '폐업했거나 정보가 없는 장소입니다.' }));
  const result = probe(body, { action: 'advance' });
  assert.equal(result.issueCode, 'NAVER_UNAVAILABLE_NOTICE');
  assert.equal(scroll.scrollTop, 0); assert.deepEqual(counts(), { cardClicks: 0, menuClicks: 0 });
});

test('closed popup DOM with hidden visibility or a transparent ancestor cannot block list capture', () => {
  for (const style of [{ visibility: 'hidden' }, { opacity: '0' }]) {
    const { body } = fixture();
    const wrapper = dom({ children: [dom({ cls: '_unvailable_popup_content_hrpj3_27', text: '폐업했거나 정보가 없는 장소입니다.' })] });
    wrapper.computedStyle = style; body.children.push(wrapper);
    const result = probe(body); assert(!result.issue); assert.equal(result.cards.length, 2);
  }
});
