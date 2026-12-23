import test from 'node:test';
import assert from 'node:assert/strict';

test('collector shows pending-card reasons and permits diagnostic export even with no successful reads', async () => {
  const prior = { document: globalThis.document, chrome: globalThis.chrome, location: globalThis.location };
  const element = () => ({ textContent: '', children: [], hidden: false, disabled: false,
    append(child) { this.children.push(child); }, replaceChildren() { this.children = []; },
    addEventListener(type, listener) { this[type] = listener; } });
  try {
    for (const recordCount of [180, 0]) {
      const controls = new Map(['list-name', 'progress', 'meter', 'current', 'status', 'pause', 'resume', 'all',
        'export', 'dashboard', 'pending-section', 'pending', 'records'].map(id => [`#${id}`, element()]));
      const job = { id: `view-${recordCount}`, status: 'needs-review', records: Array.from({ length: recordCount }, (_, i) =>
        ({ placeId: String(1000 + i), placeName: `장소 ${i}`, address: '상세 주소', url: 'https://map.naver.com/p/entry/place/1000' })),
        list: { id: 'folder', name: 'cuisine', expectedCount: 751 },
        pendingCards: [{ name: '보류 식당', reason: '이 카드의 상세 주소 미확인', observedIndex: 180, attempts: 2 }] };
      globalThis.document = { querySelector: selector => controls.get(selector), createElement: element };
      globalThis.location = new URL(`chrome-extension://test/collector.html?job=${job.id}`);
      globalThis.chrome = { runtime: { id: 'test-extension', openOptionsPage() {} },
        storage: { local: { async get(key) { return { [key]: [job] }; } } } };
      await import(`../extension/collector.js?view-test=${recordCount}`);
      assert.match(controls.get('#progress').textContent, new RegExp(`${recordCount}/751`));
      assert.match(controls.get('#progress').textContent, /보류 기록 1건/);
      assert.equal(controls.get('#pending-section').hidden, false);
      const row = controls.get('#pending').children[0];
      assert.equal(row.children[0].textContent, '보류 식당'); assert.match(row.children[1].textContent, /상세 주소 미확인/);
      assert.equal(controls.get('#export').disabled, false); assert.equal(controls.get('#resume').disabled, false);
      assert.equal(controls.get('#records').children.length, Math.min(20, recordCount));
      assert.equal(job.records.length, recordCount);
    }
  } finally { Object.assign(globalThis, prior); }
});
