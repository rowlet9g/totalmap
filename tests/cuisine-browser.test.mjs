import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { dom } from './helpers/dom.mjs';
import { startCuisinePreview } from '../extension/background.js';
import { openCuisinePreview } from '../extension/core/preview-tab.js';
import { openCuisinePanel, readCuisineSample } from '../extension/core/cuisine-browser.js';

test('startup requires opt-in and existing permissions, and reuses an already restored preview', async () => {
  const tabs = [], selected = [];
  let enabled = false, allowed = false;
  const api = { storage: { local: { get: async key => ({ [key]: enabled }) } },
    permissions: { contains: async ({ origins }) => { assert.deepEqual(origins, ['https://map.kakao.com/*']); return allowed; } },
    runtime: { getURL: path => 'chrome-extension://example/' + path },
    windows: { update: async id => selected.push(id) },
    tabs: { query: async () => tabs, create: async args => tabs.push({ ...args, id: 12, windowId: 8 }),
      update: async id => selected.push(id) } };
  await startCuisinePreview(api); enabled = true; await startCuisinePreview(api);
  assert.equal(tabs.length, 0);
  allowed = true; await startCuisinePreview(api); await startCuisinePreview(api);
  assert.equal(tabs.length, 1); assert.equal(tabs[0].active, false);
  assert.deepEqual(selected, []); await openCuisinePreview(api); assert.deepEqual(selected, [12, 8]);
});

test('serialized panel navigation clicks MY and a single scoped folder only once', () => {
  const clicks = [];
  const link = (text, cls = '') => {
    const el = dom({ tag: 'a', text, cls, attrs: { href: '#' } });
    el.click = () => clicks.push(text);
    return el;
  };
  const directory = dom({ cls: 'favorite_directory', children: [link('cuisine')] });
  const document = dom({ children: [link('cuisine'), dom({ tag: 'li', cls: 'favorite favorite-INACTIVE',
    children: [link('MY', 'mainmenutab')] }), dom({ cls: 'FavoriteListView', children: [directory] })] });
  const run = (steps, origin = 'https://map.kakao.com') =>
    vm.runInNewContext('(' + openCuisinePanel.toString() + ')(steps)', { steps, document, location: { origin } });
  assert.equal(run([], 'https://example.com'), 'wrong-map');
  assert.equal(run([]), 'my'); assert.equal(run(['my']), 'folder');
  assert.equal(run(['my', 'folder']), 'waiting');
  const duplicate = link('cuisine'); duplicate.parentElement = directory; directory.children.push(duplicate);
  assert.equal(run(['my']), 'ambiguous'); assert.deepEqual(clicks, ['MY', 'cuisine']);
});

const source = [{ name: '식당', address: '서울 예시구 예시로 10' }];
function mock({ stale = false, missing = false, wrong = false } = {}) {
  const ops = [], page = { guard: 'guard', list: { name: 'cuisine', filter: '전체', expectedCount: 24 },
    cards: [{ ...source[0], index: 0 }, { name: '기타', address: '경기 예시시 예시로 10', index: 1 }] };
  const api = { tabs: { get: async id => {
    assert.equal(id, 91); return { status: 'complete', url: 'https://map.kakao.com/' };
  } }, scripting: { executeScript: async ({ target, func, args }) => {
    assert.deepEqual(target, { tabId: 91, frameIds: [0] });
    const reply = result => [{ frameId: 0, result }];
    if (func === openCuisinePanel) return reply(wrong ? 'wrong-list' : 'ready');
    const [req] = args;
    ops.push(req.action);
    if (req.action === 'peek') return reply(stale && ops.length > 1 ? { ...page, guard: 'changed' } : page);
    assert.equal(req.index, 0); assert.equal(req.guard, page.guard);
    if (req.action === 'open-card') return reply(page);
    assert.equal(req.action, 'detail');
    if (missing) return reply({ kind: 'kakao-probe-error', error: '정보창 없음' });
    return reply({ selectedCard: page.cards[0], detail: { ...source[0], source: 'visible-kakao-place-infowindow',
      placeId: '123', url: 'https://place.map.kakao.com/123' } });
  } } };
  return { run: () => readCuisineSample(api, 91, source, () => {}, async () => {}), ops };
}
test('live preview opens only matching cards, then checks the unchanged page', async () => {
  const { ops, run } = mock();
  const result = await run();
  assert.equal(result.rows[0].status, 'matched'); assert.equal(result.cardCount, 2);
  assert.equal(result.expectedCards, 24); assert.deepEqual(result.operations, []);
  assert.deepEqual(ops, ['peek', 'open-card', 'detail', 'peek']);
});
test('missing popup stays pending, wrong folder and mid-run page change reject results', async () => {
  const { ops, run } = mock({ missing: true });
  assert.equal((await run()).rows[0].status, 'check-id');
  assert.equal(ops.filter(op => op === 'open-card').length, 1);
  await assert.rejects(mock({ stale: true }).run(), /바뀌/);
  await assert.rejects(mock({ wrong: true }).run(), /목록/);
});
