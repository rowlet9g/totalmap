import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { dom } from './helpers/dom.mjs';
import { inspectKakaoSavedList } from '../extension/core/kakao-list.js';

// Actual parent/class/tag relationships, with two synthetic place names and
// addresses. Original account data stays in ignored data/diagnostics only.
const fixture = JSON.parse(readFileSync(new URL('./fixtures/kakao-list-20261030.json', import.meta.url), 'utf8'));
function page(change = () => {}) {
  const rows = structuredClone(fixture);
  change(rows);
  const children = parent => rows.map((row, index) => ({ row, index })).filter(value => value.row.parent === parent)
    .map(({ row, index }) => dom({ tag: row.tag, cls: row.cls, text: row.text ?? '', attrs: row.attrs ?? {}, children: children(index) }));
  const root = dom({ tag: 'body', children: children(null) });
  const clicks = [];
  for (const node of root.querySelectorAll('a')) node.click = () => clicks.push(node.textContent);
  return { root, clicks };
}
function run(root, request = {}, hostname = 'map.kakao.com') {
  const result = JSON.parse(JSON.stringify(vm.runInNewContext(`(${inspectKakaoSavedList.toString()})(request)`, {
    document: root, location: { hostname, href: `https://${hostname}/?test=secret-query` }, URL, request,
  })));
  if (result?.kind === 'kakao-probe-error') throw Error(result.error);
  return result;
}

test('observed Kakao markup reads the count, registration sort, exact page and scoped fields without pretending completion', () => {
  const { root } = page();
  const result = run(root);
  assert.equal(result.list.name, 'cuisine'); assert.equal(result.list.expectedCount, 124);
  assert.equal(result.list.sort, '등록순'); assert.equal(result.list.filter, '전체');
  assert.deepEqual(result.pagination, { currentPage: 1, pageNumbers: [1, 2] });
  assert.equal(result.cards.length, 2); assert.equal(result.cards[0].name, '예시식당 A');
  assert.equal(result.cards[0].address, '서울 예시구 예시로 10');
  assert.equal(result.cards[0].placeId, null); assert.equal(result.list.id, null);
  assert.equal(result.complete, false); assert.equal(result.notesExcluded, true);
  assert(!JSON.stringify(result).includes('secret-query'));
});

test('explicit canonical links give IDs; arbitrary handler numbers and data attributes never do', () => {
  const { root } = page(rows => {
    const links = rows.filter(row => row.cls === 'link_txt');
    links[0].attrs = { href: 'https://place.map.kakao.com/12345?private=secret', 'data-id': 'different-id' };
    links[1].attrs = { href: 'javascript:show(98765)', 'data-id': '98765' };
  });
  const result = run(root);
  assert.equal(result.cards[0].placeId, '12345'); assert.equal(result.cards[0].url, 'https://place.map.kakao.com/12345');
  assert.equal(result.cards[1].placeId, null); assert.equal(result.cards[1].linkKind, 'script-handler');
  assert(!JSON.stringify(result).includes('98765')); assert(!JSON.stringify(result).includes('private'));
});

test('note text and a misleading nearby address are excluded; missing actual address fails', () => {
  const { root } = page();
  const card = root.querySelectorAll('li.FavoriteDetailItem')[0];
  card.children.push(dom({ tag: 'span', cls: 'memo', text: 'PRIVATE NOTE' }));
  assert(!JSON.stringify(run(root)).includes('PRIVATE NOTE'));
  const broken = page(rows => { rows.find(row => row.cls === 'desc_region').cls = 'memo'; });
  assert.throws(() => run(broken.root), /주소/);
});

test('page navigation clicks the observed numeric page, never a disabled group-next button', () => {
  const { root, clicks } = page();
  const { guard } = run(root);
  const result = run(root, { action: 'page', page: 2, guard });
  assert.deepEqual(clicks, ['2']); assert.equal(result.transitionVerified, false);
  for (const target of [0, 1, 3, '2']) assert.throws(() => run(root, { action: 'page', page: target, guard }));
  assert.deepEqual(clicks, ['2']);
});

test('stale page content, altered sorting, or missing guards cannot click a place or a menu', () => {
  const { root, clicks } = page();
  const { guard } = run(root);
  assert.throws(() => run(root, { action: 'open-card', index: 0 }), /바뀌었습니다/);
  for (const edit of [rows => { rows.find(row => row.cls === 'link_txt').text = '다른 지점'; },
    rows => { rows.find(row => row.text === '등록순').text = '이름순'; },
    rows => { rows.find(row => row.text === '124').text = '125'; }]) {
    const changed = page(edit);
    assert.throws(() => run(changed.root, { action: 'open-card', index: 0, guard }), /바뀌었습니다/);
    assert.deepEqual(changed.clicks, []);
  }
  run(root, { action: 'open-card', index: 1, guard });
  assert.deepEqual(clicks, ['예시식당 B']);
  run(root, { action: 'sort-open', guard });
  assert.equal(clicks.length, 2); assert.match(clicks[1], /등록순/);
});

test('wrong host, wrong list, filtered results and malformed/ambiguous pages fail closed', () => {
  const { root } = page(); assert.equal(run(root, {}, 'example.com'), null);
  for (const edit of [rows => { rows.find(row => row.text === 'cuisine').text = '다른 목록'; },
    rows => { rows.find(row => row.text === '전체').text = '음식점'; },
    rows => { rows.find(row => row.text === '124').text = '12x4'; },
    rows => { rows.find(row => row.cls === 'INACTIVE').cls = 'ACTIVE'; }])
    assert.throws(() => run(page(edit).root));
  assert.throws(() => run(root, { action: 'delete' }));
});

test('name ordering selects only the observed open sort menu; unrelated matching text cannot be clicked', () => {
  const { root } = page(); const { guard } = run(root); let selected = 0;
  const option = dom({ tag: 'a', text: '이름순' }); option.click = () => { selected++; };
  const menu = dom({ tag: 'ul', cls: 'list_opt', children: [dom({ tag: 'li', children: [option] })] });
  root.children.push(menu);
  assert.throws(() => run(root, { action: 'sort-select', guard }), /이름순/);
  const sortFilter = root.querySelectorAll('.FilterSelectBoxView')[1];
  root.children.pop(); menu.parentElement = sortFilter; sortFilter.children.push(menu);
  const result = run(root, { action: 'sort-select', guard });
  assert.equal(selected, 1); assert.equal(result.transitionVerified, false);
});

test('the selected card binds to an explicit detail link and matching info-window name, without retaining notes', () => {
  const { root } = page(); const { guard } = run(root);
  const detailLink = dom({ tag: 'a', cls: 'detail', text: '상세보기', attrs: { href: '#' } });
  const name = dom({ tag: 'a', cls: 'name', text: '예시식당 A', attrs: { href: 'https://place.map.kakao.com/12345?secret=omitted' } });
  const popup = dom({ cls: 'PlaceInfoWindow', children: [
    dom({ cls: 'head_tooltip', children: [dom({ tag: 'strong', cls: 'placename', children: [name] }), detailLink] }),
    dom({ cls: 'content_place', children: [dom({ tag: 'p', cls: 'address', text: '서울 예시구 예시로 10' })] }),
    dom({ cls: 'memo', text: 'PRIVATE NOTE' }),
  ] }); root.children.push(popup); popup.parentElement = root;
  const result = run(root, { action: 'detail', index: 0, guard });
  assert.equal(result.detail.placeId, '12345'); assert.equal(result.detail.address, '서울 예시구 예시로 10');
  assert.equal(result.complete, false); assert(!JSON.stringify(result).includes('secret'));
  assert(!JSON.stringify(result).includes('PRIVATE NOTE'));
  assert.throws(() => run(root, { action: 'detail', index: 1, guard }), /이름이 다릅니다/);
  name.attrs.href = 'https://other.example/12345';
  assert.throws(() => run(root, { action: 'detail', index: 0, guard }), /명시적인/);
});
