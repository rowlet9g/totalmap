import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePlaceLink, providerForPage } from '../extension/core/links.js';
test('Naver canonicalization removes queries and fragments', () => {
  assert.deepEqual(parsePlaceLink('https://map.naver.com/p/entry/place/123?secret=abc#private'),
    { provider: 'naver', id: '123', url: 'https://map.naver.com/p/entry/place/123' });
});
test('Naver place frame links are recognized', () => assert.equal(parsePlaceLink('https://pcmap.place.naver.com/restaurant/123/home').id, '123'));

test('observed airport route reads explicit ID without treating saved-list pages as details', () => {
  assert.deepEqual(parsePlaceLink('https://pages.map.naver.com/airport/ends/pc/home/9100000061?private=excluded'),
    { provider: 'naver', id: '9100000061', url: 'https://map.naver.com/p/entry/place/9100000061' });
  for (const url of ['https://pages.map.naver.com/airport/ends/pc/home/0',
    'https://pages.map.naver.com/save-pages/pc/detail-list/9100000061',
    'https://pages.map.naver.com.attacker.example/airport/ends/pc/home/9100000061']) assert.equal(parsePlaceLink(url), null);
});

test('observed train home preserves the actual station ID and rejects unrelated transit paths', () => {
  assert.deepEqual(parsePlaceLink('https://pt.map.naver.com/end-train/ends/pc/9100000057/home?private=excluded'),
    { provider: 'naver', id: '9100000057', url: 'https://map.naver.com/p/entry/place/9100000057' });
  assert.deepEqual(parsePlaceLink('https://pt.map.naver.com/end-bus/ends/pc/9100000059/home'),
    { provider: 'naver', id: '9100000059', url: 'https://map.naver.com/p/entry/place/9100000059' });
  for (const path of ['/end-train/ends/pc/9100000057/timetable', '/end-train/ends/pc/0/home', '/unknown/9100000057/home'])
    assert.equal(parsePlaceLink(`https://pt.map.naver.com${path}`), null);
  assert.equal(parsePlaceLink('https://pt.map.naver.com.attacker.example/end-train/ends/pc/9100000057/home'), null);
});

test('the user-observed theater URL keeps its explicit ID without private query data', () => {
  assert.deepEqual(parsePlaceLink('https://pcmap.place.naver.com/theater/9100000053/home?private=excluded'),
    { provider: 'naver', id: '9100000053', url: 'https://map.naver.com/p/entry/place/9100000053' });
});

test('the observed school and new venue home types use explicit IDs while unrelated paths stay unresolved', () => {
  for (const type of ['school', 'newVenueType']) assert.deepEqual(parsePlaceLink(`https://pcmap.place.naver.com/${type}/9100000055/home`),
    { provider: 'naver', id: '9100000055', url: 'https://map.naver.com/p/entry/place/9100000055' });
  for (const href of ['https://pcmap.place.naver.com/school/9100000055/review',
    'https://pcmap.place.naver.com/school/not-an-id/home', 'https://pcmap.place.naver.com/school/0/home',
    'https://pcmap.place.naver.com.attacker.example/school/9100000055/home']) assert.equal(parsePlaceLink(href), null);
});
test('Kakao itemId becomes stable place link', () => assert.equal(parsePlaceLink('https://map.kakao.com/?itemId=456&x=1').url, 'https://place.map.kakao.com/456'));
test('Google places without stable IDs remain unresolved', () => {
  const p = parsePlaceLink('https://www.google.com/maps/place/Test?authuser=1'); assert.equal(p.id, null); assert(p.unresolved); assert(!p.url.includes('authuser'));
});
test('Google supported query place ID is retained without other parameters', () => {
  const p = parsePlaceLink('https://www.google.com/maps/search/?query_place_id=ChIJ123&authuser=1');
  assert.equal(p.id, 'pid:ChIJ123'); assert(!p.url.includes('authuser'));
});
test('malicious schemes and lookalike domains are rejected', () => {
  for (const url of ['javascript:alert(1)', 'https://map.naver.com.evil.test/place/123', 'file:///maps/place/123', 'https://evil.test/123'])
    assert.equal(parsePlaceLink(url), null);
});
test('only map pages are eligible for capture', () => {
  assert.equal(providerForPage('https://www.google.com/search?q=hello'), null);
  assert.equal(providerForPage('https://www.google.com/maps/'), 'google');
  assert.equal(providerForPage('https://map.naver.com/p/'), 'naver');
  assert.equal(providerForPage('https://map.kakao.com/'), 'kakao');
});
