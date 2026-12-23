import test from 'node:test';
import assert from 'node:assert/strict';

test('popup connects Kakao with only Kakao map and loopback permissions and preserves the selected tab/provider', async () => {
  const previousDocument = globalThis.document, previousChrome = globalThis.chrome;
  const controls = new Map();
  for (const selector of ['#status', '#read-detail', '#read-place', '#detail-name', '#category', '#connect-naver', '#dashboard', '#capture', '#collect-list', '#resume-list', '#collection-limit', '#connect-agent'])
    controls.set(selector, { value: '', textContent: '', addEventListener(type, callback) { this[type] = callback; } });
  let allowed = true; const grants = [], settings = [], opened = [];
  globalThis.document = { querySelector: selector => controls.get(selector) };
  globalThis.chrome = { runtime: { id: 'test-extension', getURL: file => `chrome-extension://test/${file}` },
    tabs: { query: async () => [{ id: 42, url: 'https://map.kakao.com/' }], create: async value => opened.push(value) },
    permissions: { request: async value => { grants.push(value); return allowed; } },
    storage: { local: { set: async value => settings.push(value) } } };
  try {
    await import('../extension/popup.js');
    const button = controls.get('#connect-agent');
    await button.click({ target: button });
    assert.deepEqual(grants, [{ origins: ['https://map.kakao.com/*', 'http://127.0.0.1/*'] }]);
    assert.deepEqual(settings, [{ 'totalmap-agent-connection': { enabled: true, tabId: 42, provider: 'kakao' } }]);
    assert.deepEqual(opened, [{ url: 'chrome-extension://test/agent.html?tab=42', active: true }]);
    allowed = false; await button.click({ target: button });
    assert.equal(settings.length, 1); assert.equal(opened.length, 1); assert.equal(button.disabled, false);
    assert.match(controls.get('#status').textContent, /권한/);
  } finally { globalThis.document = previousDocument; globalThis.chrome = previousChrome; }
});
