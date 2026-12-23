import test from 'node:test';
import assert from 'node:assert/strict';
import { checkpointCards, compareCuisine, savedCuisine, selectCuisine } from '../extension/core/cuisine-pilot.js';
import { createCuisineAddJob, resumeJob } from '../extension/core/jobs.js';

function fixture() {
  const original = { id: 'first', verificationJobId: 'again', category: 'cuisine', limit: null,
    enumerationComplete: true, status: 'enumerated',
    list: { id: 'folder', name: 'cuisine', sort: '장소명순', expectedCount: 6 },
    records: Array.from({ length: 6 }, (_, i) => {
      const placeId = String(100 + i), url = 'https://map.naver.com/p/entry/place/' + placeId;
      return { placeId, url, fieldSourceUrl: url, listContext: { id: 'folder' }, cardKey: placeId,
        placeName: '식당 ' + i, address: '서울 예시구 예시로 ' + i + ' B1층, 1층',
        nameEvidence: 'detail-dom', addressEvidence: 'detail-dom', capturedAt: '2026-10-12T10:00:00Z' };
    }) };
  return [original, { ...structuredClone(original), id: 'again', verificationJobId: null }];
}
const sample = () => selectCuisine(savedCuisine(fixture()));
const match = { name: '식당 0', address: '서울 예시구 예시로 0 지하1층,1층 (예시동)',
  placeId: '200', url: 'https://place.map.kakao.com/200' };

test('uses prior independent reads with a five-place bound and excludes notes and account metadata', () => {
  const doc = savedCuisine(fixture());
  doc.places[0].note = 'PRIVATE';
  const places = selectCuisine(doc);
  assert.equal(places.length, 5);
  assert.equal(places[0].country, 'UNKNOWN');
  assert.equal(selectCuisine(doc, 1).length, 1);
  assert(!JSON.stringify(places).includes('PRIVATE'));
  assert.equal(savedCuisine([]), null);
  for (const limit of [0, 6, 2.2, NaN]) assert.throws(() => selectCuisine(doc, limit));
});
test('rejects inconsistent source, folder, duplicate and wrong-provider evidence', () => {
  for (const change of [d => d.category = 'bar', d => d.enumerationComplete = false,
    d => d.verification.rereadJobId = 'first', d => d.verification.orderMatchedCount--,
    d => d.places[0].url = match.url, d => d.places[0].listId = 'other', d => d.places[5].placeId = '100']) {
    const doc = savedCuisine(fixture()); change(doc); assert.throws(() => selectCuisine(doc));
  }
});
test('partial evidence never implies absence, automatic add, or a change of country', () => {
  const result = compareCuisine(sample(), [match]);
  assert.deepEqual(result.rows.map(row => row.status), ['matched', 'search', 'search', 'search', 'search']);
  assert.equal(result.rows[0].source.country, 'UNKNOWN');
  assert.deepEqual(result.operations, []); assert.equal(result.syncReady, false);
  assert.deepEqual(compareCuisine(sample(), []).operations, []);
});
test('unit, floor, branch, multiple candidates and shared destination IDs require review', () => {
  for (const cards of [[match, match], [{ ...match, name: '식당 0 본점' }],
    [{ ...match, address: '서울 예시구 예시로 0' }], [{ ...match, address: match.address + ' 102호' }]]) {
    assert.equal(compareCuisine(sample(), cards).rows[0].status, 'review');
  }
  const places = sample();
  const other = { ...match, name: places[1].name, address: places[1].address };
  assert.deepEqual(compareCuisine(places, [match, other]).rows.slice(0, 2).map(r => r.status), ['review', 'review']);
  assert.equal(compareCuisine(places, [{ ...match, url: null }]).rows[0].status, 'check-id');
});
test('historical checkpoint enriches only its own page/card pair', () => {
  const job = { kind: 'kakao-collection', provider: 'kakao', category: 'cuisine', listName: 'cuisine',
    pages: { '1': { cards: [{ ...match, index: 0, placeId: null, url: null }] } },
    records: [{ ...match, page: 1, index: 0, listAddress: match.address, evidence: { nameMatched: true, addressMatched: true } }] };
  assert.equal(compareCuisine(sample(), checkpointCards(job)).rows[0].status, 'matched');
  job.records[0].name = 'other';
  assert.throws(() => checkpointCards(job));
  job.listName = 'bar'; assert.throws(() => checkpointCards(job));
});

function trial() {
  const doc = savedCuisine(fixture());
  const bindings = { naver: { accountId: 'n', listId: 'folder', category: 'cuisine' },
    kakao: { accountId: 'k', listId: 'target', category: 'cuisine' } };
  const job = createCuisineAddJob(doc, [match], bindings);
  const state = { naver: true, kakao: false }, writes = [], saved = [];
  const read = async context => ({ ...context, complete: true, authenticated: true, country: 'KR',
    present: state[context.provider], categories: state[context.provider] ? ['cuisine'] : [], capturedAt: new Date().toISOString() });
  const adapters = { naver: { read }, kakao: { read, setMembership: async (context, operation) => {
    writes.push(operation); state.kakao = operation.present;
  } } };
  const run = (j = job) => resumeJob(j, adapters, async snapshot => saved.push(snapshot));
  return { bindings, doc, job, state, writes, saved, adapters, run };
}
test('limited route uses two current single-list reads, verifies an add and skips it on a fresh run', async () => {
  const t = trial();
  assert.equal((await t.run()).status, 'verified');
  assert.deepEqual(t.writes, [{ listId: 'target', category: 'cuisine', present: true }]);
  assert(t.saved.some(s => s.operations[0].status === 'executing'));
  assert.equal((await t.run(createCuisineAddJob(t.doc, [match], t.bindings))).status, 'verified');
  assert.equal(t.writes.length, 1);
});
test('no partial, ambiguous, stale, wrong-account, wrong-list or unknown-country writes', async () => {
  const { doc, bindings } = trial();
  const overseas = structuredClone(doc);
  overseas.places[0].country = 'JP';
  assert.throws(() => createCuisineAddJob(overseas, [match], bindings));
  for (const candidates of [[], [match, match], [{ ...match, address: 'elsewhere' }]])
    assert.throws(() => createCuisineAddJob(doc, candidates, bindings));
  for (const update of [{ present: undefined }, { accountId: 'other' }, { authenticated: false },
    { country: 'UNKNOWN' }, { complete: false }, { listIds: { cuisine: 'other' } }, { address: 'other' },
    { capturedAt: '2000-01-01T00:00:00Z' }, { categories: ['bar'] }]) {
    const t = trial(), read = t.adapters.kakao.read;
    t.adapters.kakao.read = async ctx => ({ ...await read(ctx), ...update });
    assert.equal((await t.run()).status, 'blocked'); assert.deepEqual(t.writes, []);
  }
  const t = trial(); t.state.naver = false;
  assert.equal((await t.run()).status, 'blocked'); assert.deepEqual(t.writes, []);
  t.job.operations[0].desiredPresent = false;
  await assert.rejects(t.run(), /범위/);
});
test('lost response never triggers another click, including when membership remains absent', async () => {
  for (const applied of [true, false]) {
    const t = trial();
    t.adapters.kakao.setMembership = async () => { t.writes.push(true); t.state.kakao = applied; throw Error('lost'); };
    assert.equal((await t.run()).status, 'blocked');
    assert.equal((await t.run(t.saved.at(-1))).status, applied ? 'verified' : 'blocked');
    assert.equal(t.writes.length, 1);
  }
});
