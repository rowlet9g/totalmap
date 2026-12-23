import test from 'node:test';
import assert from 'node:assert/strict';
import { restoreAgent } from '../extension/background.js';

test('extension restart replaces only connection pages for its bound map and shows the one-time transit permission control', async () => {
  const base = 'chrome-extension://' + 'e'.repeat(32) + '/';
  const removed = [], created = [];
  const api = {
    storage: { local: { get: async () => ({ 'totalmap-agent-connection': { enabled: true, tabId: 42 } }) } },
    runtime: { getURL: file => base + file },
    permissions: { contains: async value => { assert.deepEqual(value.origins, ['https://pt.map.naver.com/*']); return false; } },
    tabs: {
      get: async id => { assert.equal(id, 42); return { url: 'https://map.naver.com/p/favorite', windowId: 7 }; },
      query: async () => [
        { id: 10, url: base + 'agent.html?tab=42', active: false },
        { id: 11, url: base + 'agent.html?tab=99', active: false },
        { id: 12, url: base + 'agent.html-other?tab=42', active: false },
        { id: 13, url: 'https://map.naver.com/p/favorite', active: true },
        { id: 14, url: 'https://unrelated.example/agent.html?tab=42', active: false }],
      remove: async ids => removed.push(...ids), create: async value => created.push(value),
    },
  };
  await restoreAgent(api);
  assert.deepEqual(removed, [10]);
  assert.deepEqual(created, [{ url: base + 'agent.html?tab=42', windowId: 7, active: true }]);
});

test('restart cannot open a connection or close tabs when the explicit source map is absent', async () => {
  const api = { storage: { local: { get: async () => ({ 'totalmap-agent-connection': { enabled: true, tabId: 42 } }) } },
    tabs: { get: async () => ({ url: 'https://unrelated.example/' }), query: async () => assert.fail('Unrelated tabs'),
      remove: async () => assert.fail('Unrelated tabs'), create: async () => assert.fail('Wrong source') } };
  await restoreAgent(api);
});

test('Kakao connection restoration retains its provider and never requests Naver transit access', async () => {
  let url = 'https://map.kakao.com/'; const created = [];
  const api = { storage: { local: { get: async () => ({ 'totalmap-agent-connection': { enabled: true, tabId: 42, provider: 'kakao' } }) } },
    runtime: { getURL: file => `chrome-extension://${'e'.repeat(32)}/${file}` },
    permissions: { contains: async () => assert.fail('Kakao does not need Naver permission') },
    tabs: { get: async () => ({ url, windowId: 7 }), query: async () => [],
      create: async options => created.push(options), remove: async () => assert.fail('No prior connection') } };
  await restoreAgent(api); assert.equal(created.length, 1); assert.equal(created[0].windowId, 7);
  url = 'https://map.naver.com/'; await restoreAgent(api); assert.equal(created.length, 1);
});
