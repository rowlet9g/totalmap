import test from 'node:test';
import assert from 'node:assert/strict';
test('popup opens one automatic collector for its original map tab and checks panel permission', async () => {
  const previousDocument = globalThis.document, previousChrome = globalThis.chrome;
  const controls = new Map();
  for (const selector of ['#status', '#read-detail', '#read-place', '#detail-name', '#category', '#connect-naver',
    '#dashboard', '#capture', '#collect-list', '#resume-list', '#collection-limit', '#connect-agent'])
    controls.set(selector, { value: '', textContent: '', addEventListener(type, callback) { this[type] = callback; } });
  controls.get('#category').value = 'cuisine'; controls.get('#collection-limit').value = '5';
  const opened = []; let permitted = true, site = 'https://map.naver.com/p/favorite';
  globalThis.document = { querySelector: selector => controls.get(selector) };
  globalThis.chrome = { runtime: { id: 'test-extension', getURL: path => `chrome-extension://test-extension/${path}` },
    tabs: { async query() { return [{ id: 42, url: site }]; }, async create(input) { opened.push(input); } },
    permissions: { async contains() { return permitted; } },
  };
  try {
    await import('../extension/popup.js');
    const button = controls.get('#collect-list'); await button.click({ target: button });
    const url = new URL(opened[0].url); assert.equal(url.pathname, '/collector.html');
    assert.equal(url.searchParams.get('tab'), '42'); assert.equal(url.searchParams.get('category'), 'cuisine');
    assert.equal(url.searchParams.get('limit'), '5');
    controls.get('#collection-limit').value = 'all'; await button.click({ target: button });
    assert.equal(new URL(opened[1].url).searchParams.get('limit'), 'all');
    permitted = false; await button.click({ target: button }); assert.equal(opened.length, 2);
    assert.match(controls.get('#status').textContent, /패널 연결/);
    permitted = true; site = 'https://map.kakao.com/'; await button.click({ target: button }); assert.equal(opened.length, 2);
    assert.equal(button.disabled, false);
  } finally { globalThis.document = previousDocument; globalThis.chrome = previousChrome; }
});
