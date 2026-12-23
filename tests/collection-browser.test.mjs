import test from 'node:test';
import assert from 'node:assert/strict';
import { naverBrowserAdapter } from '../extension/core/collection-browser.js';
const folder = '33333333333333333333333333333333';
const list = { id: folder, name: 'cuisine', expectedCount: 10, sort: '최신순' };
const card = { index: 0, key: 'key', name: '표본 식당', listedAddress: '표시 주소' };
function mock(mode = 'success') {
  const calls = [], updates = []; let polls = 0, active = false;
  return { calls, updates, setActive(value) { active = value; }, api: {
    tabs: { async get() { return { active, url: mode === 'left-site' ? 'https://unrelated.example/' : 'https://map.naver.com/p/entry/place/200' }; },
      async update(id, input) { updates.push({ id, ...input }); active = input.active; } },
    scripting: { async executeScript(input) {
      calls.push(input);
      if (input.func.name === 'inspectNaverSavedList') {
        if (mode === 'panel-missing') return [{ frameId: 0, result: null }];
        return [{ frameId: 7, result: { list, cards: [card], scroll: { top: 0, height: 400, viewport: 400, atEnd: true } } }];
      }
      polls++;
      const stale = mode === 'stale' || (mode === 'success' && polls < 3);
      return [{ frameId: 9, result: { sourceUrl: `https://pcmap.place.naver.com/place/${stale ? '100' : '200'}/home`,
        name: stale ? '이전 식당' : card.name, address: '경기 상세 주소' } }];
    } },
  } };
}

test('card actions inject into the discovered saved frame only, never arbitrary frames', async () => {
  const fake = mock(); const adapter = naverBrowserAdapter(fake.api, 1, async () => {});
  await adapter.panel('click', list, card);
  assert.equal(fake.calls.length, 2); assert.equal(fake.calls[0].args[0].action, 'peek');
  assert.deepEqual(fake.calls[1].target, { tabId: 1, frameIds: [7] });
  assert.equal(fake.calls[1].args[0].card.key, card.key);
});

test('an observed frame avoids duplicate scans but still validates the live mutation and stops on lost frames', async () => {
  const fake = mock(); const adapter = naverBrowserAdapter(fake.api, 42, async () => {});
  await adapter.panel('peek', list);
  await adapter.panel('click', list, card);
  assert.equal(fake.calls.length, 2);
  assert.deepEqual(fake.calls[1].target, { tabId: 42, frameIds: [7] });
  assert.deepEqual(fake.calls[1].args, [{ action: 'click', expected: list, card }]);
  fake.api.scripting.executeScript = async input => {
    assert.deepEqual(input.target, { tabId: 42, frameIds: [7] });
    return [{ frameId: 7, result: { issue: '선택 직전 카드 변경', issueCode: 'CARD_SELECTION_CHANGED' } }];
  };
  await assert.rejects(adapter.panel('click', list, card), error => error.code === 'CARD_SELECTION_CHANGED');
  fake.api.scripting.executeScript = async input => {
    assert.deepEqual(input.target, { tabId: 42, frameIds: [7] });
    throw Error('Frame with ID 7 was removed.');
  };
  await assert.rejects(adapter.panel('click', list, card), /Frame with ID 7/);
  fake.api.tabs.get = async () => ({ url: 'https://unrelated.example/' });
  await assert.rejects(adapter.panel('click', list, card), /다른 사이트/);
  assert.equal(fake.updates.length, 0);
});

test('loading activates only the validated Naver tab, once, and missing panels cannot trigger a switch', async () => {
  const fake = mock(); const adapter = naverBrowserAdapter(fake.api, 42, async () => {});
  await adapter.panel('advance', list); await adapter.panel('load-more', list); await adapter.panel('bottom', list);
  assert.deepEqual(fake.updates, [{ id: 42, active: true }]);
  fake.setActive(false); await adapter.panel('advance', list); assert.equal(fake.updates.length, 1);
  await adapter.panel('load-more', list); assert.equal(fake.updates.length, 2);
  const missing = mock('panel-missing'); await assert.rejects(naverBrowserAdapter(missing.api, 42, async () => {}).panel('advance', list));
  assert.equal(missing.updates.length, 0);
});

test('production waits use the worker without injecting a timer and recheck the bound source', async () => {
  const fake = mock(), messages = [];
  fake.api.runtime = { async sendMessage(message) { messages.push(message);
    return { kind: 'totalmap-delay-complete', tabId: message.tabId, milliseconds: message.milliseconds }; } };
  const adapter = naverBrowserAdapter(fake.api, 42);
  await adapter.wait(750);
  assert.equal(fake.calls.length, 0);
  assert.deepEqual(messages, [{ type: 'totalmap-map-delay', tabId: 42, milliseconds: 750 }]);
  fake.api.runtime.sendMessage = async () => {
    fake.api.tabs.get = async () => ({ url: 'https://unrelated.example/' });
    return { kind: 'totalmap-delay-complete', tabId: 42, milliseconds: 750 };
  };
  await assert.rejects(adapter.wait(750), /다른 사이트/);
  const missing = mock('left-site'); await assert.rejects(naverBrowserAdapter(missing.api, 42).wait(750));
  assert.equal(missing.calls.length, 0);
});

test('failed or mismatched worker responses stop rather than silently falling back to a page timer', async () => {
  for (const response of [undefined, { kind: 'totalmap-delay-error', error: 'worker stopped' },
    { kind: 'totalmap-delay-complete', tabId: 99, milliseconds: 750 },
    { kind: 'totalmap-delay-complete', tabId: 42, milliseconds: 100 }]) {
    const fake = mock(); fake.api.runtime = { sendMessage: async () => response };
    await assert.rejects(naverBrowserAdapter(fake.api, 42).wait(750));
    assert.equal(fake.calls.length, 0);
  }
  const fake = mock(); fake.api.runtime = { sendMessage: async () => { throw Error('channel closed'); } };
  await assert.rejects(naverBrowserAdapter(fake.api, 42).wait(750), /channel closed/);
});

test('additional loading re-enters the same frame before returning and stops if the user leaves the source between moves', async () => {
  const fake = mock();
  await naverBrowserAdapter(fake.api, 42, async () => {}).panel('load-more', list);
  assert.deepEqual(fake.calls.map(input => input.args?.[0]?.action), ['peek', 'peek', 'peek', 'load-more', 'bottom']);
  assert.deepEqual(fake.calls.at(-1).target, { tabId: 42, frameIds: [7] });
  const changed = mock();
  const adapter = naverBrowserAdapter(changed.api, 42, async () => {
    if (changed.calls.some(input => input.args?.[0]?.action === 'load-more'))
      changed.api.tabs.get = async () => ({ url: 'https://unrelated.example/' });
  });
  await assert.rejects(adapter.panel('load-more', list), /다른 사이트/);
  assert(!changed.calls.some(input => input.args?.[0]?.action === 'bottom'));
});

test('already-arriving pages are observed before another boundary or window transition', async () => {
  const fake = mock(); let scans = 0;
  const original = fake.api.scripting.executeScript;
  fake.api.scripting.executeScript = async input => {
    const result = await original(input);
    if (input.func.name === 'inspectNaverSavedList' && ++scans > 1)
      result[0].result.cards = [card, { ...card, key: 'next', index: 1 }];
    return result;
  };
  const view = await naverBrowserAdapter(fake.api, 42, async () => {}).panel('load-more', list);
  assert.equal(view.cards.length, 2); assert.equal(fake.updates.length, 0);
  assert(fake.calls.every(input => input.args[0].action === 'peek'));
});

test('a page loaded by restoring the source window is not triggered a second time', async () => {
  const fake = mock(); let restored = false;
  fake.api.tabs.get = async () => ({ active: true, windowId: 17, url: 'https://map.naver.com/p/favorite/myPlace/folder/' + folder });
  fake.api.windows = { async get() { return { state: 'minimized' }; },
    async update(id, options) { assert.equal(id, 17); if (options.state === 'normal') restored = true; } };
  const original = fake.api.scripting.executeScript;
  fake.api.scripting.executeScript = async input => {
    const result = await original(input);
    if (input.func.name === 'inspectNaverSavedList') {
      result[0].result.scroll.visibility = 'hidden';
      if (restored) result[0].result.cards = [card, { ...card, key: 'next', index: 1 }];
    }
    return result;
  };
  const view = await naverBrowserAdapter(fake.api, 42, async () => {}).panel('load-more', list);
  assert.equal(view.cards.length, 2); assert(restored);
  assert(fake.calls.every(input => input.args[0].action === 'peek'));
});

test('hidden additional loading reveals only the window owning the validated map tab', async () => {
  const fake = mock(); const windowUpdates = [];
  fake.api.tabs.get = async () => ({ active: true, windowId: 17, url: 'https://map.naver.com/p/favorite/myPlace/folder/' + folder });
  fake.api.windows = {
    async get(id) { assert.equal(id, 17); return { state: 'minimized' }; },
    async update(id, options) { windowUpdates.push({ id, ...options }); },
  };
  const original = fake.api.scripting.executeScript;
  fake.api.scripting.executeScript = async input => {
    const results = await original(input);
    if (input.func.name === 'inspectNaverSavedList') results[0].result.scroll.visibility = 'hidden';
    return results;
  };
  const adapter = naverBrowserAdapter(fake.api, 42, async () => {});
  await adapter.panel('peek', list); await adapter.panel('click', list, card);
  assert.equal(windowUpdates.length, 0);
  await adapter.panel('load-more', list);
  assert.deepEqual(windowUpdates, [{ id: 17, state: 'normal', focused: true }]);
  assert.deepEqual(fake.updates, [{ id: 42, active: true }]);
  fake.api.tabs.get = async () => ({ windowId: 17, url: 'https://unrelated.example/' });
  await assert.rejects(adapter.panel('load-more', list));
  assert.equal(windowUpdates.length, 1);
});

test('a still-hidden focused source window is restored once, preserving its size mode and no other window', async () => {
  const fake = mock(); const windowUpdates = [];
  fake.api.tabs.get = async () => ({ active: true, windowId: 17, url: 'https://map.naver.com/p/favorite/myPlace/folder/' + folder });
  fake.api.windows = {
    async get(id) { assert.equal(id, 17); return { state: 'maximized' }; },
    async update(id, options) { windowUpdates.push({ id, ...options }); },
  };
  const original = fake.api.scripting.executeScript;
  fake.api.scripting.executeScript = async input => {
    const results = await original(input);
    if (input.func.name === 'inspectNaverSavedList') results[0].result.scroll.visibility = 'hidden';
    return results;
  };
  const adapter = naverBrowserAdapter(fake.api, 42, async () => {});
  await adapter.panel('load-more', list); await adapter.panel('load-more', list);
  assert.deepEqual(windowUpdates, [
    { id: 17, focused: true }, { id: 17, state: 'minimized' },
    { id: 17, state: 'maximized', focused: true }, { id: 17, focused: true },
  ]);
  assert(fake.calls.filter(input => input.args?.[0]?.action === 'load-more')
    .every(input => input.target.tabId === 42 && input.target.frameIds[0] === 7));
});

test('window restoration survives a lost source but cannot continue scrolling after that loss', async () => {
  const fake = mock(); const windowUpdates = []; let minimized = false;
  fake.api.tabs.get = async () => ({ active: true, windowId: 17,
    url: minimized ? 'https://unrelated.example/' : 'https://map.naver.com/p/favorite/myPlace/folder/' + folder });
  fake.api.windows = {
    async get() { return { state: 'normal' }; },
    async update(id, options) { windowUpdates.push({ id, ...options }); if (options.state === 'minimized') minimized = true; },
  };
  const original = fake.api.scripting.executeScript;
  fake.api.scripting.executeScript = async input => {
    const results = await original(input);
    if (input.func.name === 'inspectNaverSavedList') results[0].result.scroll.visibility = 'hidden';
    return results;
  };
  const adapter = naverBrowserAdapter(fake.api, 42, async () => {
    if (minimized) throw Error('source unavailable');
  });
  await assert.rejects(adapter.panel('load-more', list), /source unavailable/);
  assert.deepEqual(windowUpdates.at(-1), { id: 17, state: 'normal', focused: true });
  assert(!fake.calls.some(input => input.args?.[0]?.action === 'load-more'));
});

test('a later loading boundary can restore visibility only after real card-count growth', async () => {
  const fake = mock(); const windowUpdates = []; let loaded = 20;
  fake.api.tabs.get = async () => ({ active: true, windowId: 17, url: 'https://map.naver.com/p/favorite/myPlace/folder/' + folder });
  fake.api.windows = {
    async get() { return { state: 'normal' }; },
    async update(id, options) { windowUpdates.push({ id, ...options }); },
  };
  const original = fake.api.scripting.executeScript;
  fake.api.scripting.executeScript = async input => {
    const results = await original(input);
    if (input.func.name === 'inspectNaverSavedList') {
      results[0].result.scroll.visibility = 'hidden';
      results[0].result.cards = Array.from({ length: loaded }, () => card);
    }
    return results;
  };
  const adapter = naverBrowserAdapter(fake.api, 42, async () => {});
  await adapter.panel('load-more', list); await adapter.panel('load-more', list);
  assert.equal(windowUpdates.filter(value => value.state === 'minimized').length, 1);
  loaded = 40; await adapter.panel('load-more', list);
  assert.equal(windowUpdates.filter(value => value.state === 'minimized').length, 2);
  loaded = 20; await adapter.panel('load-more', list);
  assert.equal(windowUpdates.filter(value => value.state === 'minimized').length, 2);
  assert(windowUpdates.every(value => value.id === 17));
});

test('delayed detail navigation must settle to the clicked name/explicit ID twice before acceptance', async () => {
  const fake = mock(); const adapter = naverBrowserAdapter(fake.api, 1, async () => {});
  const detail = await adapter.detail(card, '100');
  assert.equal(detail.placeId, '200'); assert.equal(detail.placeName, card.name); assert.equal(detail.address, '경기 상세 주소');
  assert.equal(fake.calls.length, 4); assert.equal(detail.complete, false);
});

test('stale fields, lost panel and unrelated tabs cannot produce a saved detail or card click', async () => {
  const stale = mock('stale'); await assert.rejects(naverBrowserAdapter(stale.api, 1, async () => {}).detail(card, '100'),
    error => error.code === 'CARD_DETAIL_UNAVAILABLE' && /자동 읽기 실패/.test(error.message));
  for (const mode of ['left-site', 'panel-missing']) {
    const fake = mock(mode); await assert.rejects(naverBrowserAdapter(fake.api, 1, async () => {}).panel('click', list, card));
    assert(!fake.calls.some(value => value.args?.[0].action === 'click'));
  }
});

test('browser injection and tab failures are never classified as card-local timeouts', async () => {
  const fake = mock(); fake.api.scripting.executeScript = async () => { throw Error('Cannot access contents of the page'); };
  await assert.rejects(naverBrowserAdapter(fake.api, 1, async () => {}).detail(card, null),
    error => error.code === undefined && /Cannot access/.test(error.message));
  const gone = mock('left-site');
  await assert.rejects(naverBrowserAdapter(gone.api, 1, async () => {}).detail(card, null),
    error => error.code === undefined && /다른 사이트/.test(error.message));
});

test('only a scoped card-selection change gets a recoverable navigation code', async () => {
  for (const issueCode of ['CARD_SELECTION_CHANGED', undefined]) {
    const fake = mock(); const original = fake.api.scripting.executeScript;
    fake.api.scripting.executeScript = async input => input.args?.[0]?.action === 'click' ?
      [{ frameId: 7, result: { issue: '선택 직전 검사 실패', issueCode } }] : original(input);
    await assert.rejects(naverBrowserAdapter(fake.api, 1, async () => {}).panel('click', list, card),
      error => error.code === issueCode);
  }
});
