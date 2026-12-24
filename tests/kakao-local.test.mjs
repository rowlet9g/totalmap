import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { planSearch, searchCuisine } from '../scripts/kakao-local.mjs';
import { compareCuisine } from '../extension/core/cuisine-pilot.js';

const key = 'test-only-not-a-real-api-key';
const source = { placeId: '1234', name: '예시식당 본점', address: '서울특별시 예시구 예시로 21 지하1층',
  country: 'UNKNOWN', note: 'private', listId: 'private-list' };
const candidate = { id: '735', place_name: source.name, road_address_name: '서울 예시구 예시로 21 B1층',
  address_name: '서울 예시구 예시동 123', place_url: 'http://place.map.kakao.com/735',
  phone: 'not-needed', x: '127', y: '37' };
const payload = (documents, meta = {}) => ({ documents, meta: {
  total_count: documents.length, pageable_count: documents.length, is_end: true, ...meta } });
const reply = data => ({ ok: true, json: async () => data });
const search = (documents, meta = {}, places = [source]) =>
  searchCuisine(places, { key, request: async () => reply(payload(documents, meta)) });

const building = { ...candidate, road_address_name: '서울 예시구 예시로 21' };
function priorData() {
  const card = { name: source.name, address: source.address, index: 0 };
  const checkpoint = { kind: 'kakao-collection', provider: 'kakao', category: 'cuisine', listName: 'cuisine',
    pages: { 1: { cards: [card] } }, records: [{ ...card, page: 1, listAddress: card.address, placeId: candidate.id,
      url: 'https://place.map.kakao.com/' + candidate.id, evidence: { nameMatched: true, addressMatched: true } }] };
  const trial = {
    search: { action: 'kakao-trial', operation: 'search', run: 'same', placeId: candidate.id, name: source.name, address: source.address },
    verify: { action: 'kakao-trial', operation: 'verify', id: 'verified', run: 'same' },
    report: { commandId: 'verified', type: 'completed', result: { phase: 'saved', group: 'cuisine', placeId: candidate.id } },
  };
  return { checkpoint, trial };
}
const searchWith = (evidence, docs = [building], meta = {}, place = source) =>
  searchCuisine([place], { key, ...evidence, request: async () => reply(payload(docs, meta)) });

test('only independent same-ID detail with a full address can resolve a missing floor', async () => {
  const { checkpoint, trial } = priorData();
  for (const evidence of [{ checkpoint }, { trial }]) {
    const result = await searchWith(evidence);
    assert.equal(result.rows[0].status, 'matched');
    assert.equal(result.rows[0].evidence, Object.keys(evidence)[0]);
    const [item] = result.rows[0].candidates;
    assert.equal(item.sameAddress, false);
    assert.equal(item.address, building.road_address_name);
    assert.equal(item.detailAddress, source.address);
    assert.deepEqual(result.operations, []);
    assert.equal(result.syncReady, false);
  }
  const multi = { ...source, address: source.address + ', 1층' };
  trial.search.address += ',1층';
  assert.equal((await searchWith({ trial }, [building], {}, multi)).rows[0].status, 'matched');
  assert.equal((await searchWith({}, [building], {}, multi)).rows[0].reason, 'missing-floor');
});

test('even known IDs cannot override differences in branch, floor, unit, completeness or duplicate candidates', async () => {
  const old = priorData();
  const alias = { ...building, place_name: 'Example 식당' };
  const changed = await searchWith(old, [alias]);
  assert.equal(changed.rows[0].reason, 'name-difference');
  assert.equal(changed.rows[0].candidates[0].name, alias.place_name);
  const other = { ...building, id: '736', place_url: 'https://place.map.kakao.com/736' };
  for (const docs of [[other], [building, other], [{ ...building, road_address_name: building.road_address_name + ' 1층' }],
    [{ ...building, road_address_name: building.road_address_name + '0' }]]) {
    assert.equal((await searchWith(old, docs)).rows[0].status, 'review');
  }
  assert.equal((await searchWith(old, [building], { is_end: false })).rows[0].status, 'review');
  old.trial.search.address += ' 101호';
  assert.equal((await searchWith(old)).rows[0].reason, 'conflicting-detail');
  const unit = { ...source, address: old.trial.search.address };
  assert.equal((await searchWith({ trial: old.trial }, [building], {}, unit)).rows[0].status, 'review');
});

test('trial evidence must be bound to the same completed cuisine verification before network use', async () => {
  for (const change of [t => t.search.run = 'wrong', t => t.report.result.placeId = '999',
    t => t.report.type = 'failed', t => t.report.commandId = 'different', t => t.report.result.group = 'bar']) {
    const { trial } = priorData();
    change(trial);
    await assert.rejects(searchCuisine([source], { key, trial, request: () => assert.fail('unexpected API call') }), /시험/);
  }
});

test('keyword GET uses only the region and name and returns a read-only match with a canonical ID', async () => {
  const result = await searchCuisine([source], { key, request: async (url, options) => {
    assert.equal(url.origin + url.pathname, 'https://dapi.kakao.com/v2/local/search/keyword.json');
    assert.deepEqual(Object.fromEntries(url.searchParams), { query: '서울 예시구 예시식당 본점', size: '15', page: '1' });
    assert.equal(options.method, 'GET');
    assert.equal(options.headers.Authorization, 'KakaoAK ' + key);
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
    return reply(payload([candidate]));
  } });
  assert.equal(result.requests, 1);
  assert.equal(result.rows[0].status, 'matched');
  assert.equal(result.rows[0].candidates[0].url, 'https://place.map.kakao.com/735');
  assert.deepEqual(result.operations, []);
  assert.equal(result.syncReady, false);
  for (const value of [key, 'private', 'not-needed']) assert.ok(!JSON.stringify(result).includes(value));
});

test('exact lot address can match, but a missing floor, branch difference or another ID needs review', async () => {
  const lot = { ...source, address: candidate.address_name };
  assert.equal((await search([candidate], {}, [lot])).rows[0].status, 'matched');
  const second = { ...candidate, id: '736', place_url: 'https://place.map.kakao.com/736' };
  for (const docs of [[{ ...candidate, road_address_name: '서울 예시구 예시로 21' }],
    [{ ...candidate, place_name: '예시식당 지점' }], [candidate, second],
    [candidate, { ...second, road_address_name: '서울 예시구 다른로 15' }]]) {
    assert.equal((await search(docs)).rows[0].status, 'review');
  }
});

test('no result, incomplete pages, and inaccessible extra results never imply absence or authorize saving', async () => {
  const none = await search([]);
  assert.equal(none.rows[0].status, 'not-found');
  assert.deepEqual(none.operations, []);
  for (const meta of [{ is_end: false }, { total_count: 2 }]) {
    assert.equal((await search([candidate], meta)).rows[0].reason, 'partial-results');
  }
});

test('one shared query makes one call and a reused Kakao ID cannot match two Naver records', async () => {
  const result = await search([candidate], {}, [source, { ...source, placeId: '987' }]);
  assert.equal(result.requests, 1);
  assert.deepEqual(result.rows.map(r => r.reason), ['shared-kakao-id', 'shared-kakao-id']);
});

test('a Korean address is required before search, foreign or unknown regions never leave the PC', async () => {
  const rows = [{ ...source, country: 'JP' }, { ...source, address: 'Tokyo Example 1' }];
  const result = await searchCuisine(rows, { key, request: () => assert.fail('unexpected network') });
  assert.equal(result.requests, 0);
  assert.deepEqual(result.rows.map(r => r.status), ['excluded', 'review']);
  for (const size of [0, 6]) assert.throws(() => planSearch(Array(size).fill(source)));
});

test('API failures stop the batch, do not retry or expose request credentials', async () => {
  for (const status of [400, 401, 403, 429, 500, null]) {
    let calls = 0;
    await assert.rejects(searchCuisine([source, { ...source, name: '다른 식당' }], { key, request: async () => {
      calls++;
      if (!status) throw Error(key);
      return { ok: false, status, json: async () => ({ message: key }) };
    } }), e => !e.message.includes(key) && e.message.includes(status ? String(status) : '연결 실패'));
    assert.equal(calls, 1);
  }
  await assert.rejects(searchCuisine([source], { key: '', request: () => assert.fail() }), /REST_API_KEY/);
});

test('bad links, inconsistent IDs, malformed documents and counts fail closed', async () => {
  for (const change of [{ id: '99' }, { place_url: 'https://example.com/735' },
    { place_url: 'https://map.naver.com/p/entry/place/735' }, { address_name: null }])
    await assert.rejects(search([{ ...candidate, ...change }]), /형식 오류/);
  await assert.rejects(search([candidate], { total_count: 0 }), /형식 오류/);
  await assert.rejects(searchCuisine([source], { key, request: async () => reply({}) }), /형식 오류/);
});

test('same strict floor matching as the existing preview, with no automatic preview job', async () => {
  const place = { ...source, address: '서울 예시구 예시로 21 지하1층' };
  const result = await search([candidate], {}, [place]);
  const preview = compareCuisine([place], result.rows[0].candidates);
  assert.equal(preview.rows[0].status, 'matched');
  assert.deepEqual(preview.operations, []);
});

test('CLI requires a mode and masks keys even on errors', () => {
  const file = fileURLToPath(new URL('../scripts/cuisine-search.mjs', import.meta.url));
  for (const args of [['--check-key'], [], ['--live', 'missing', '6']]) {
    const run = spawnSync(process.execPath, [file, ...args], {
      env: { ...process.env, KAKAO_REST_API_KEY: key }, encoding: 'utf8' });
    assert.equal(run.status, args[0] === '--check-key' ? 0 : 1);
    assert.ok(!(run.stdout + run.stderr).includes(key));
  }
});
