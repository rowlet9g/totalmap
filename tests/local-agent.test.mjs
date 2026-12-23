import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAgentCommand, executeAgentCommand, waitForAgentCommand, connectAgentSession } from '../extension/core/local-agent.js';

test('initial attachment waits for a late server and validates the same bound map before every handshake', async () => {
  let sourceChecks = 0; const sent = [], waits = [], notices = [];
  const api = { tabs: { async get(id) { assert.equal(id, 42); sourceChecks++; return { url: 'https://map.naver.com/p/favorite' }; } },
    runtime: { getManifest: () => ({ version: '0.1.0' }) } };
  const attached = await connectAgentSession(api, 42, {
    async request(data) { sent.push(data); if (sent.length === 1) throw new TypeError('Failed to fetch'); return { session: 'a'.repeat(64) }; },
    async wait(ms) { waits.push(ms); }, async onWaiting(error) { notices.push(error.name); },
  });
  assert.equal(attached.session, 'a'.repeat(64)); assert.equal(sourceChecks, 2);
  assert.deepEqual(sent, [{ tabId: 42, version: '0.1.0', provider: 'naver' }, { tabId: 42, version: '0.1.0', provider: 'naver' }]);
  assert.deepEqual(waits, [2000]); assert.deepEqual(notices, ['TypeError']);
});

test('initial connection never retries a missing or changed source, forbidden session, or malformed attachment', async () => {
  const api = { tabs: { async get() { return { url: 'https://map.naver.com/p/favorite' }; } },
    runtime: { getManifest: () => ({ version: '0.1.0' }) } };
  let attempts = 0;
  await assert.rejects(connectAgentSession(api, 42, {
    async request() { attempts++; throw new TypeError('Failed to fetch'); },
    async wait() { api.tabs.get = async () => ({ url: 'https://unrelated.example/' }); },
  }), /다른 사이트/); assert.equal(attempts, 1);
  for (const source of ['missing', 'malformed']) {
    api.tabs.get = async () => { if (source === 'missing') throw new TypeError('No such tab'); return { url: 'bad-url' }; };
    await assert.rejects(connectAgentSession(api, 42, { request: async () => assert.fail('Invalid source'),
      wait: async () => assert.fail('Source failures must stop') }));
  }
  api.tabs.get = async () => ({ url: 'https://map.naver.com/p/favorite' });
  await assert.rejects(connectAgentSession(api, 42, {
    request: async () => { throw Object.assign(Error('Invalid session'), { status: 403 }); },
    wait: async () => assert.fail('Forbidden attachment must stop'),
  }), /Invalid session/);
  await assert.rejects(connectAgentSession(api, 42, { request: async () => ({ session: '' }),
    wait: async () => assert.fail('Invalid attachment must stop') }), /연결 응답/);
});

test('stopping bootstrap prevents another attachment and does not start extraction', async () => {
  let stopped = false, attempts = 0;
  const api = { tabs: { async get() { return { url: 'https://map.naver.com/p/favorite' }; } },
    runtime: { getManifest: () => ({ version: '0.1.0' }) } };
  const attached = await connectAgentSession(api, 42, { shouldStop: () => stopped,
    async request() { attempts++; throw new TypeError('Failed to fetch'); }, async wait() { stopped = true; },
  });
  assert.equal(attached, null); assert.equal(attempts, 1);
});

test('pre-dispatch polling recovers after server replacement without replaying a received command or retrying forbidden sessions', async () => {
  const pending = [Object.assign(Error('server registry not updated'), { status: 400 }), new TypeError('Failed to fetch'),
    Object.assign(Error('server recovering'), { status: 503 }), { command: { id: 'received-once', action: 'status' } }];
  let requests = 0, waits = 0;
  const result = await waitForAgentCommand({ request: async () => { requests++; const value = pending.shift(); if (value instanceof Error) throw value; return value; },
    wait: async milliseconds => { assert.equal(milliseconds, 2000); waits++; } });
  assert.equal(result.command.id, 'received-once'); assert.equal(requests, 4); assert.equal(waits, 3);
  let forbiddenRequests = 0;
  await assert.rejects(waitForAgentCommand({ request: async () => { forbiddenRequests++; throw Object.assign(Error('Invalid session'), { status: 403 }); },
    wait: async () => assert.fail('Forbidden sessions must stop') }), /Invalid session/);
  assert.equal(forbiddenRequests, 1);
  assert.deepEqual(await waitForAgentCommand({ shouldStop: () => true, request: async () => assert.fail('Stopped'), wait: async () => assert.fail('Stopped') }), { command: null });
});

test('local agent only allows fixed navigation, extraction and restart operations, never eval or service writes', () => {
  for (const action of ['eval', 'save', 'delete', 'move', 'fetch', 'shell', 'cookies']) assert.throws(() => validateAgentCommand({ id: 'valid', action }));
  for (const command of [{ id: '../escape', action: 'status' }, { id: 'valid', action: 'panel', operation: 'click' },
    { id: 'valid', action: 'navigation', operation: 'select-folder', name: '다른 목록' },
    { id: 'valid', action: 'collect', category: '__proto__' }]) assert.throws(() => validateAgentCommand(command));
  assert.equal(validateAgentCommand({ id: 'collect-myplace', action: 'collect', category: 'landmark' }).action, 'collect');
  assert.throws(() => validateAgentCommand({ id: 'compare', action: 'status', compareJobId: 'other' }));
  assert.throws(() => validateAgentCommand({ id: 'compare', action: 'diagnostics', compareJobId: 'other' }));
  assert.throws(() => validateAgentCommand({ id: 'compare', action: 'diagnostics', jobId: 'first', compareJobId: 42 }));
  for (const delayMilliseconds of [-1, 2001, 1.5, '500'])
    assert.throws(() => validateAgentCommand({ id: 'delay', action: 'diagnostics', delayMilliseconds }));
  assert.throws(() => validateAgentCommand({ id: 'delay', action: 'collect', category: 'cuisine', delayMilliseconds: 500 }));
  assert.equal(validateAgentCommand({ id: 'delay', action: 'diagnostics', delayMilliseconds: 500 }).delayMilliseconds, 500);
  for (const command of [
    { id: 'image', action: 'status', screenshot: true, jobId: 'job', structure: true },
    { id: 'image', action: 'diagnostics', screenshot: true, structure: true },
    { id: 'image', action: 'diagnostics', screenshot: true, jobId: 'job' },
    { id: 'image', action: 'diagnostics', screenshot: 'true', jobId: 'job', structure: true }
  ]) assert.throws(() => validateAgentCommand(command));
});

test('screenshot diagnostics require both a failed collection and an inaccessible root document', async () => {
  const previous = globalThis.chrome;
  const job = { id: 'job', status: 'failed', records: [], pendingCards: [] };
  globalThis.chrome = { runtime: { id: 'test' }, storage: { local: { get: async () => ({ 'totalmap-collections-v1': [job] }) } } };
  let captures = 0, rootAccessible = false;
  const api = { tabs: {
    get: async () => ({ id: 42, active: true, windowId: 17, url: 'https://map.naver.com/p/favorite' }),
    query: async () => [{ id: 42 }],
    captureVisibleTab: async () => { captures++; return 'data:image/png;base64,aA=='; }
  }, scripting: { executeScript: async input => {
    if (rootAccessible && !input.target.allFrames) return [{ frameId: 0, result: { host: 'map.naver.com', structure: [] } }];
    throw Error('document inaccessible');
  } } };
  const command = { id: 'image', action: 'diagnostics', jobId: 'job', structure: true, screenshot: true };
  try {
    const result = await executeAgentCommand(command, api, 42);
    assert.equal(result.screenshot.completed, true); assert.equal(captures, 1);
    job.status = 'enumerated';
    assert.equal((await executeAgentCommand(command, api, 42)).screenshot.completed, false);
    job.status = 'failed'; rootAccessible = true;
    assert.equal((await executeAgentCommand(command, api, 42)).screenshot.completed, false);
    assert.equal(captures, 1);
  } finally {
    if (previous === undefined) delete globalThis.chrome; else globalThis.chrome = previous;
  }
});

test('crashed source tabs can still request extension restart while other commands stop', async () => {
  const api = { tabs: { async get() { return { url: 'https://map.naver.com/p/favorite', discarded: true }; } } };
  assert.deepEqual(await executeAgentCommand({ id: 'restart', action: 'reload' }, api, 1), { reload: true });
  await assert.rejects(executeAgentCommand({ id: 'state', action: 'status' }, api, 1), /메모리/);
});

test('map refresh only reloads the explicit bound Naver tab and never accepts a supplied URL or other scope', async () => {
  const reloads = [];
  const api = { tabs: { async get() { return { url: 'https://map.naver.com/p/favorite' }; },
    async reload(tabId) { reloads.push(tabId); } } };
  const result = await executeAgentCommand({ id: 'refresh-map', action: 'reload', scope: 'map', tabId: 999,
    url: 'https://unrelated.example/' }, api, 42);
  assert.deepEqual(reloads, [42]); assert.equal(result.mapReload, true); assert.equal(result.reload, undefined);
  assert.throws(() => validateAgentCommand({ id: 'refresh', action: 'reload', scope: 'arbitrary' }));
  api.tabs.get = async () => ({ url: 'https://unrelated.example/' });
  await assert.rejects(executeAgentCommand({ id: 'refresh-map', action: 'reload', scope: 'map' }, api, 42), /다른 사이트/);
  assert.equal(reloads.length, 1);
});

test('an inaccessible child frame still permits root-path diagnosis but never becomes a successful field read', async () => {
  const targets = [];
  const api = { tabs: { async get() { return { url: 'https://map.naver.com/p/favorite' }; } },
    scripting: { async executeScript(input) {
      targets.push(input.target);
      if (input.target.allFrames) throw Error('Cannot access contents of the page');
      return [{ frameId: 0, result: { host: 'map.naver.com', structure: [], frameSources: ['https://unavailable.example'] } }];
    } } };
  const result = await executeAgentCommand({ id: 'diagnose', action: 'diagnostics', structure: true }, api, 42);
  assert.equal(result.frames.length, 0);
  assert.equal(result.probeErrors.length, 3);
  assert(result.probeErrors.every(probe => /Cannot access/.test(probe.error)));
  assert.deepEqual(result.structure[0].frameSources, ['https://unavailable.example']);
  assert.deepEqual(targets[3], { tabId: 42, frameIds: [0] });
  assert.equal(result.job, null);
});

test('explicit map recovery reveals only the window owning the validated bound Naver tab', async () => {
  const effects = [];
  const api = { tabs: {
    async get() { return { url: 'https://map.naver.com/p/favorite', windowId: 17 }; },
    async update(id, options) { effects.push(['tab', id, options]); },
    async reload(id) { effects.push(['reload', id]); },
  }, windows: {
    async get(id) { assert.equal(id, 17); return { state: 'minimized' }; },
    async update(id, options) { effects.push(['window', id, options]); },
  } };
  const result = await executeAgentCommand({ id: 'reveal-map', action: 'reload', scope: 'map', reveal: true,
    tabId: 999, windowId: 888 }, api, 42);
  assert.equal(result.mapWindowRevealed, true);
  assert.deepEqual(effects, [['tab', 42, { active: true }], ['window', 17, { state: 'normal', focused: true }], ['reload', 42]]);
  api.tabs.get = async () => ({ url: 'https://unrelated.example/', windowId: 17 });
  await assert.rejects(executeAgentCommand({ id: 'reveal-map', action: 'reload', scope: 'map', reveal: true }, api, 42), /다른 사이트/);
  assert.equal(effects.length, 3);
  assert.throws(() => validateAgentCommand({ id: 'reveal-map', action: 'status', reveal: true }));
  assert.throws(() => validateAgentCommand({ id: 'reveal-map', action: 'reload', scope: 'map', reveal: 'true' }));
});

test('delay diagnostics separate worker responses from unavailable map documents without hiding either failure', async () => {
  const api = { tabs: { get: async () => ({ url: 'https://map.naver.com/p/favorite' }) },
    scripting: { executeScript: async () => { throw Error('document inaccessible'); } },
    runtime: { sendMessage: async message => ({ kind: 'totalmap-delay-complete', tabId: message.tabId, milliseconds: message.milliseconds }) } };
  const result = await executeAgentCommand({ id: 'timing', action: 'diagnostics', delayMilliseconds: 500 }, api, 42);
  assert.equal(result.delayProbe.completed, true); assert.equal(result.delayProbe.requestedMilliseconds, 500);
  assert(result.probeErrors.every(probe => probe.error === 'document inaccessible'));
  api.runtime.sendMessage = async () => { throw Error('worker unavailable'); };
  const failed = await executeAgentCommand({ id: 'timing-failure', action: 'diagnostics', delayMilliseconds: 500 }, api, 42);
  assert.equal(failed.delayProbe.completed, false); assert.equal(failed.delayProbe.error, 'worker unavailable');
  assert.equal(failed.probeErrors.length, result.probeErrors.length);
});

test('a separate loading window moves only the bound saved-list tab, without accepting URLs or tab IDs', async () => {
  const folder = '22222222222222222222222222222222';
  const url = `https://map.naver.com/p/favorite/myPlace/folder/${folder}`;
  let windowId = 17; const creates = [];
  const api = { tabs: { async get() { return { url, windowId, index: 2 }; } },
    scripting: { async executeScript() { return [{ frameId: 7, result: {
      list: { id: folder, name: 'cafeteria', expectedCount: 130, sort: '장소명순' }, cards: [], scroll: {} } }]; } },
    windows: { async create(options) { creates.push(options); windowId = 18; return { id: 18 }; } } };
  const result = await executeAgentCommand({ id: 'separate-map', action: 'navigation', operation: 'separate-window',
    tabId: 999, url: 'https://unrelated.example/' }, api, 42);
  assert.deepEqual(creates, [{ tabId: 42, type: 'normal', focused: true }]);
  assert.equal(result.originalWindowId, 17); assert.equal(result.windowId, 18);
  api.tabs.get = async () => ({ url: 'https://unrelated.example/', windowId: 17 });
  await assert.rejects(executeAgentCommand({ id: 'separate-map', action: 'navigation', operation: 'separate-window' }, api, 42));
  assert.equal(creates.length, 1);
  api.tabs.get = async () => ({ url, windowId: 17 });
  api.scripting.executeScript = async () => [{ frameId: 7, result: null }];
  await assert.rejects(executeAgentCommand({ id: 'separate-map', action: 'navigation', operation: 'separate-window' }, api, 42));
  assert.equal(creates.length, 1);
});
