import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { inspectNaverDetailFields } from '../extension/core/detail.js';
import { dom } from './helpers/dom.mjs';

// Minimal field hierarchy copied from the user's 2026-10-06 diagnostic.
// No cookies, reviews, notes, images or unrelated screen data are retained.
const name = '예시식당 본점';
const address = '경기 예시시 예시구 예시로 19-2 1층';
const span = (cls, text) => dom({ tag: 'span', cls, text });
function fixture({ heading = name, addressLabel = '주소', missingAddress = false, hiddenAddress = false,
  doubleAddress = false, renamedTitle = false, currentTitle = false, bothTitles = false } = {}) {
  const label = text => dom({ tag: 'strong', cls: 'X2oNY', children: [span('place_blind', text)] });
  const row = () => dom({ cls: 'O8qbU tQY7D', hidden: hiddenAddress, children: [label(addressLabel),
    dom({ cls: 'vV_z_', children: [dom({ tag: 'a', cls: 'PkgBl', children: missingAddress ? [] : [span('pz7wy', address)] }),
      dom({ cls: 'nZapA', text: '인덕원역 7번 출구에서 301m' })] })] });
  const root = dom({ cls: 'BXtr_ place_pcmap_detail', children: [
    dom({ tag: 'header', attrs: { role: 'banner' }, children: [dom({ tag: 'h1', cls: 'bh9OH', text: heading })] }),
    dom({ attrs: { role: 'main' }, children: [
      dom({ cls: 'place_section no_margin', children: [
        dom({ cls: currentTitle ? 'WmLT9' : 'V4UO6', children: [span(renamedTitle ? 'changed' : currentTitle ? 'PbnXW' : 'IY7ZX', name)] }),
        ...(bothTitles ? [dom({ cls: 'WmLT9', children: [span('PbnXW', name)] })] : []),
      ] }),
      dom({ cls: 'place_section no_margin', children: [dom({ cls: 'place_section_content', children: [
        dom({ cls: 'O8qbU CFk3g', children: [label('저장 폴더'), dom({ tag: 'a', cls: 'PkgBl', children: [span('pz7wy', '과천 외 1곳')] })] }),
        row(), ...(doubleAddress ? [row()] : []),
        dom({ cls: 'O8qbU AZ9_F', children: [label('찾아가는길'), span('pz7wy', '길 안내를 주소로 오인하면 안 됨')] }),
      ] })] }),
    ] }),
  ] });
  const body = dom({ tag: 'body', children: [span('IY7ZX', '외부 추천 장소'), span('pz7wy', '외부 주소'), root] });
  return { body, root };
}
function execute(body, url = 'https://pcmap.place.naver.com/place/9100000099/home?private=excluded') {
  return vm.runInNewContext(`(${inspectNaverDetailFields.toString()})()`, { document: body, location: new URL(url) });
}

test('observed detail fields are extracted without folder names, route guidance or outside recommendations', () => {
  const result = execute(fixture().body);
  assert.equal(result.name, name); assert.equal(result.address, address);
  assert.equal(result.sourceUrl, 'https://pcmap.place.naver.com/place/9100000099/home');
  assert(!JSON.stringify(result).includes('private'));
});

test('October 19 live title hierarchy retains scoped address validation and refuses ambiguous titles', () => {
  const result = execute(fixture({ currentTitle: true }).body, 'https://pcmap.place.naver.com/restaurant/9100000026/home');
  assert.equal(result.name, name); assert.equal(result.address, address);
  assert(execute(fixture({ bothTitles: true }).body).issue);
  assert(execute(fixture({ currentTitle: true, addressLabel: '찾아가는길' }).body).issue);
  assert(execute(fixture({ currentTitle: true, heading: '이전 장소' }).body).issue);
});

test('the observed theater home route reaches the scoped field probe and still rejects theater reviews', () => {
  const result = execute(fixture().body, 'https://pcmap.place.naver.com/theater/9100000053/home');
  assert.equal(result.name, name); assert.equal(result.address, address);
  assert.equal(result.sourceUrl, 'https://pcmap.place.naver.com/theater/9100000053/home');
  assert.equal(execute(fixture().body, 'https://pcmap.place.naver.com/theater/9100000053/review'), null);
});

test('school and future home types still require the scoped detail fields and reject other views', () => {
  for (const type of ['school', 'newVenueType']) {
    assert.equal(execute(fixture().body, `https://pcmap.place.naver.com/${type}/9100000055/home`).name, name);
    assert.equal(execute(fixture().body, `https://pcmap.place.naver.com/${type}/9100000055/review`), null);
    assert(execute(fixture({ missingAddress: true }).body, `https://pcmap.place.naver.com/${type}/9100000055/home`).issue);
  }
});

test('changed selectors, wrong address labels, hidden/missing/duplicate fields fail closed', () => {
  for (const options of [{ renamedTitle: true }, { addressLabel: '찾아가는길' }, { hiddenAddress: true },
    { missingAddress: true }, { doubleAddress: true }, { heading: '이전 장소' }]) {
    const result = execute(fixture(options).body);
    assert(result.issue, JSON.stringify(options));
    assert.equal(result.address, undefined);
  }
});

test('other hosts, non-home views and duplicated detail roots never produce name/address', () => {
  const { body, root } = fixture();
  assert.equal(execute(body, 'https://unrelated.example/place/9100000099/home'), null);
  assert.equal(execute(body, 'https://pcmap.place.naver.com/place/9100000099/review'), null);
  const two = dom({ tag: 'body', children: [root, fixture().root] });
  assert(execute(two).issue);
});

// Actual public Gongju train home fields observed 2026-10-08. Saved membership
// is verified separately in the logged-in browser, never inferred from this DOM.
function trainFixture({ label = '주소', missingAddress = false, hiddenAddress = false,
  doubleAddress = false, doubleName = false, bus = false } = {}) {
  const heading = () => dom({ tag: 'h1', cls: bus ? '_end_header_title_1tz05_144' : '_end_header_title_zefxf_180', text: bus ? '예시장소04' : '예시장소03 (고속철도)' });
  const row = () => dom({ tag: 'li', cls: '_place_top_info_item_1ycns_78', children: [
    span('_blind_z6t9t_1', label), dom({ cls: '_info_wrap_2mwzi_73', children: [
      dom({ tag: 'a', attrs: { role: 'button' }, children: missingAddress ? [] : [
        dom({ tag: 'span', cls: bus ? '_info_address_text_10t8o_77' : '_info_address_text_2mwzi_73', text: bus ? '예시시 예시로 60' : '예시시 예시로 58', hidden: hiddenAddress })] })] })] });
  const root = dom({ cls: bus ? '_end_wrap_1tz05_77' : '_end_wrap_zefxf_73', children: [
    dom({ tag: 'header', cls: bus ? '_end_header_area_1tz05_88 _no_border_1tz05_104' : '_end_header_area_zefxf_120 _no_border_zefxf_140', children: [heading(), ...(doubleName ? [heading()] : [])] }),
    dom({ tag: 'ul', children: [row(), ...(doubleAddress ? [row()] : []),
      dom({ tag: 'li', cls: '_place_top_info_item_1ycns_78', children: [span('_blind_z6t9t_1', '연락처'), span('_info_address_text_2mwzi_73', '주소로 쓰지 않을 연락처')] })] })] });
  return { root, body: dom({ tag: 'body', children: [heading(), span('_info_address_text_2mwzi_73', '외부 주소'), root] }) };
}
const trainUrl = 'https://pt.map.naver.com/end-train/ends/pc/9100000057/home';
test('observed train home reads only its own header and explicitly labeled address', () => {
  const result = execute(trainFixture().body, `${trainUrl}?private=excluded`);
  assert.equal(result.name, '예시장소03 (고속철도)');
  assert.equal(result.address, '예시시 예시로 58');
  assert.equal(result.sourceUrl, trainUrl);
});
test('observed bus home uses the same scoped fields despite different CSS hash suffixes', () => {
  const result = execute(trainFixture({ bus: true }).body, 'https://pt.map.naver.com/end-bus/ends/pc/9100000059/home');
  assert.equal(result.name, '예시장소04');
  assert.equal(result.address, '예시시 예시로 60');
});
test('train reader refuses incomplete or ambiguous fields and unsupported transit views', () => {
  for (const options of [{ label: '주변' }, { missingAddress: true }, { hiddenAddress: true },
    { doubleAddress: true }, { doubleName: true }]) assert(execute(trainFixture(options).body, trainUrl).issue);
  const two = dom({ tag: 'body', children: [trainFixture().root, trainFixture().root] });
  assert(execute(two, trainUrl).issue);
  assert.equal(execute(trainFixture().body, trainUrl.replace('/home', '/timetable')), null);
  assert.equal(execute(trainFixture().body, trainUrl.replace('pt.map.naver.com', 'pt.map.naver.com.attacker.example')), null);
});

function airportFixture({ addressLabel = '주소', missingAddress = false, doubleAddress = false,
  missingName = false, infoLabel = '기본정보' } = {}) {
  const row = () => dom({ tag: 'li', cls: '_place_top_info_item_159rl_12', children: [span('_blind_z6t9t_1', addressLabel),
    dom({ tag: 'a', cls: '_btn_address_58wi8_24', attrs: { role: 'button' }, children: [
      ...(missingAddress ? [] : [span('', '예시시 예시로 62')]), span('_icon_wrapper_z6t9t_10', '아이콘')] })] });
  const root = dom({ cls: '_home_content_wrap_1scdo_126', children: [
    dom({ cls: '_place_info_title_1smtx_24', children: [dom({ tag: 'h2', text: infoLabel }),
      dom({ tag: 'button', attrs: { role: 'link' }, children: missingName ? [] : [
        dom({ tag: 'strong', cls: '_place_name_1smtx_24', text: '예시장소05' })] })] }),
    dom({ tag: 'ul', children: [row(), ...(doubleAddress ? [row()] : [])] })] });
  return { root, body: dom({ tag: 'body', children: [dom({ tag: 'strong', cls: '_place_name_1smtx_24', text: '외부 이름' }), root] }) };
}
const airportUrl = 'https://pages.map.naver.com/airport/ends/pc/home/9100000061';
test('actual airport home schema extracts basic-information name and address without icon text', () => {
  const result = execute(airportFixture().body, `${airportUrl}?private=excluded`);
  assert.equal(result.name, '예시장소05');
  assert.equal(result.address, '예시시 예시로 62');
  assert.equal(result.sourceUrl, airportUrl);
});
test('airport reader cannot borrow external names or treat unverified labels and routes as fields', () => {
  for (const options of [{ missingName: true }, { missingAddress: true }, { doubleAddress: true },
    { addressLabel: '주변' }, { infoLabel: '다른 정보' }]) assert(execute(airportFixture(options).body, airportUrl).issue);
  assert(execute(dom({ tag: 'body', children: [airportFixture().root, airportFixture().root] }), airportUrl).issue);
  assert.equal(execute(airportFixture().body, 'https://pages.map.naver.com/save-pages/pc/detail-list/9100000061'), null);
  assert.equal(execute(airportFixture().body, airportUrl.replace('9100000061', '0')), null);
});
