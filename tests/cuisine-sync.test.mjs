import test from 'node:test';
import assert from 'node:assert/strict';
import { runPilot } from '../scripts/cuisine-sync.mjs';
import { runCuisineSync, syncBatch, validateCuisineSync } from '../extension/core/cuisine-sync.js';

function fixture() {
  const places = Array.from({ length: 5 }, (_, i) => ({
    placeId: String(i+10), name: '예시점' + i, address: '서울 예시구 예시로 ' + (i+1) + ' 1층', country: 'KR',
  }));
  const cards = places.map((p,index) => ({ name: p.name, address: p.address, index }));
  const records = cards.filter(c => c.index !== 2).map(c => ({ ...c, placeId: String(20+c.index), page: 1,
    listAddress: c.address, url: 'https://place.map.kakao.com/' + (20+c.index), evidence: { nameMatched: true, addressMatched: true } }));
  const checkpoint = { kind: 'kakao-collection', provider: 'kakao', category: 'cuisine', listName: 'cuisine',
    pages: { 1: { cards } }, records };
  const run = crypto.randomUUID();
  const trial = { search: { ...places[2], run, action: 'kakao-trial', operation: 'search', placeId: '22' },
    verify: { id: 'ok', action: 'kakao-trial', operation: 'verify', run },
    report: { commandId: 'ok', type: 'completed', result: { phase: 'saved', group: 'cuisine', placeId: '22' } } };
  const state = { run, phase: 'ready' };
  const entries = new Set(['20','21','23']);
  const calls = [], history = [];
  const adapter = {
    async read(item, doc) {
      return { documentId: doc ? 'reloaded' : 'initial', total: entries.size,
        membership: entries.has(item.placeId) ? 'present' : 'absent' };
    },
    async choose(item) { calls.push('choose-' + item.placeId); },
    async save(item) {
      assert.equal(history.at(-1).pending.placeId, item.placeId);
      entries.add(item.placeId); calls.push('save-' + item.placeId);
    },
  };
  const send = (run, items, pass) => syncBatch({ run, items, pass, expiresAt: Date.now()+30000 }, state, adapter,
    async data => history.push(data));
  const request = async url => {
    const i = Number(url.searchParams.get('query').at(-1));
    return { ok: true, json: async () => ({ meta: { is_end: true, total_count: 1, pageable_count: 1 },
      documents: [{ id: String(20+i), place_url: 'https://place.map.kakao.com/' + (20+i),
        place_name: i === 4 ? 'Alias' : places[i].name, address_name: '', road_address_name: places[i].address.slice(0,-3) }] }) };
  };
  const execute = (readOnly = false, transport = send) => runPilot({ places, evidence: { checkpoint, trial }, request, run,
    key: 'fake-local-key-for-tests', send: transport, readOnly });
  return { execute, entries, calls, adapter, state, run, history };
}
test('one invocation searches five, skips existing, saves once, verifies and rechecks four without writes', async () => {
  const f = fixture();
  const result = await f.execute();
  assert.deepEqual(f.calls, ['choose-22','save-22']);
  assert.deepEqual([result.requests,result.first.added,result.first.existing,result.second.existing,result.second.review],
    [5,1,3,4,1]);
  assert.equal(result.second.added, 0);
  await assert.rejects(f.execute(), /이전 실행/);
});
test('end-to-end browser adapter waits for stable badges, verifies a different document and never toggles existing groups', async () => {
  const f = fixture();
  const store = { 'totalmap-agent-connection': { enabled: true, tabId: 42, sync: f.run, provider: 'kakao' },
    'cuisine-sync-run': { run: f.run, tabId: 42, phase: 'ready', startedAt: Date.now() } };
  let doc = 0, opened = false, selected = false, reads = 0, now = Date.now();
  const submissions = [], events = [];
  const navigate = () => { doc++; opened = false; selected = false; reads = 0; };
  const api = {
    tabs: { get: async () => ({ url: 'https://map.kakao.com/', status: 'complete' }), update: navigate, reload: navigate },
    storage: { local: { get: async k => ({ [k]: structuredClone(store[k]) }), set: async v => Object.assign(store,v) } },
    scripting: { executeScript: async ({ target, args: [item, action] }) => {
      if (target.documentIds) assert.deepEqual(target.documentIds, [String(doc)]);
      const placeId = item.placeId, present = f.entries.has(placeId);
      const result = { loggedIn: true, placeId };
      if (action === 'inspect') {
        reads++;
        result.single = present && reads > 1;
        result.empty = !result.single;
      } else if (action === 'picker-open') {
        assert.ok(reads >= 5);
        assert.equal(opened, false);
        opened = true;
        result.clicked = action;
      } else if (action === 'picker-read') {
        assert.ok(opened);
        Object.assign(result, { membership: present ? 'present' : 'absent', total: f.entries.size });
      } else {
        assert.equal(item.initialCount, 3);
        assert.equal(placeId, '22');
        assert.ok(opened && !present);
        if (action === 'choose') selected = true;
        else if (action === 'check-save') result.allowed = 'save';
        else if (action === 'save') {
          assert.equal(store['cuisine-sync-run'].pending.placeId, placeId);
          assert.ok(selected);
          submissions.push(placeId);
          f.entries.add(placeId);
          opened = false;
        } else assert.fail(action);
        result.clicked = action;
      }
      return [{ frameId: 0, documentId: String(doc), result }];
    } },
  };
  const realNow = Date.now, timeout = globalThis.setTimeout;
  try {
    Date.now = () => now;
    globalThis.setTimeout = (resolve, ms) => { now += ms; resolve(); };
    const summary = await f.execute(false, (run,items,pass) =>
      runCuisineSync({ run,items,pass,expiresAt:now+240000 }, api, 42, async event => events.push(event), () => false));
    assert.equal(summary.first.added, 1);
    assert.equal(summary.second.existing, 4);
    assert.deepEqual(submissions, ['22']);
    assert.equal(events.length, 9);
    assert.equal(doc, 9);
    assert.equal(store['cuisine-sync-run'].phase, 'complete');
  } finally { Date.now = realNow; globalThis.setTimeout = timeout; }
});
test('already present is a no-op, missing previous bookmarks block new saves', async () => {
  const f = fixture(); f.entries.add('22');
  assert.equal((await f.execute()).first.added, 0);
  assert.deepEqual(f.calls, []);
  const g = fixture(); g.entries.delete('23');
  await assert.rejects(g.execute(), /기존 목록/);
  assert.deepEqual(g.calls, []);
});
test('verification-only rerun must never save a missing bookmark, even on pass one', async () => {
  const f = fixture();
  await assert.rejects(f.execute(true), /소속 확인/);
  assert.deepEqual(f.calls, []);
  const g = fixture(); g.entries.add('22');
  const result = await g.execute(true);
  assert.deepEqual([result.requests, result.first.existing, result.second.existing], [5,4,4]);
  assert.deepEqual(g.calls, []);
});
test('a lost response or unchanged document cannot cause a second save', async () => {
  for (const lost of [true,false]) {
    const f = fixture();
    if (lost) f.adapter.save = async () => { f.calls.push('lost'); throw Error('lost'); };
    else {
      const read = f.adapter.read;
      f.adapter.read = item => read(item);
    }
    await assert.rejects(f.execute(), /lost|결과 미확인/);
    assert.equal(f.history.at(-1).pending.placeId, '22');
    await assert.rejects(f.execute(), /이전 실행/);
    assert.equal(f.calls.length, 2);
  }
});
test('commands reject deletions, repeated IDs, two additions, and any second-pass add', () => {
  const items = Array.from({length: 5}, (_, i) => ({ sourceId: String(i+10), placeId: String(i+20),
    name: '예시', addresses: ['서울 예시구 예시로 1'], mode: i === 0 ? 'add' : i === 4 ? 'review' : 'check' }));
  const c = { run: crypto.randomUUID(), expiresAt: Date.now()+30000, pass: 1, items };
  validateCuisineSync(c);
  assert.throws(() => validateCuisineSync({ ...c, pass: 2 }));
  for (const change of [{ mode: 'remove' }, { mode: 'add' }, { placeId: '20' }]) {
    const copy = structuredClone(c); Object.assign(copy.items[1], change);
    assert.throws(() => validateCuisineSync(copy));
  }
});
