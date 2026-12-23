import test from 'node:test';
import assert from 'node:assert/strict';
import { captureBoundMapTab } from '../extension/core/tab-screenshot.js';
const png = 'data:image/png;base64,aGVsbG8=';
function fixture() {
  const state = { id: 42, windowId: 17, active: true, url: 'https://map.naver.com/p/favorite/myPlace/folder/example' };
  const calls = [];
  return { state, calls, api: { tabs: {
    get: async id => { assert.equal(id, 42); return { ...state }; },
    query: async query => { assert.deepEqual(query, { windowId: 17, active: true }); return [{ id: state.active ? 42 : 99 }]; },
    captureVisibleTab: async (id, options) => { calls.push({ id, options }); return png; }
  } } };
}
test('captures only the bound active source window without navigation or permission requests', async () => {
  const f = fixture();
  const image = await captureBoundMapTab(f.api, 42);
  assert.equal(image.dataUrl, png); assert.equal(image.tabId, 42);
  assert.deepEqual(f.calls, [{ id: 17, options: { format: 'png' } }]);
});
test('unrelated or inactive sources cannot trigger a capture', async () => {
  for (const change of [{ active: false }, { url: 'https://unrelated.example/' }, { windowId: undefined }]) {
    const f = fixture(); Object.assign(f.state, change);
    await assert.rejects(captureBoundMapTab(f.api, 42)); assert.equal(f.calls.length, 0);
  }
});
test('a tab or window change during capture discards the image', async () => {
  for (const change of [{ active: false }, { windowId: 18 }, { url: 'https://map.naver.com/p/search' }]) {
    const f = fixture(); f.api.tabs.captureVisibleTab = async () => { Object.assign(f.state, change); return png; };
    await assert.rejects(captureBoundMapTab(f.api, 42), /이미지를 보존하지/);
  }
});
test('capture permission failures and malformed or oversized results are not successful images', async () => {
  const f = fixture();
  f.api.tabs.captureVisibleTab = async () => { throw Error('activeTab permission missing'); };
  await assert.rejects(captureBoundMapTab(f.api, 42), /activeTab permission missing/);
  for (const result of [undefined, 'data:text/html;base64,aA==', 'data:image/png;base64,' + 'a'.repeat(8000000)]) {
    f.api.tabs.captureVisibleTab = async () => result;
    await assert.rejects(captureBoundMapTab(f.api, 42), /형식 또는 크기/);
  }
});
