import test from 'node:test';
import assert from 'node:assert/strict';
import { executeAgentCommand, validateAgentCommand, connectAgentSession } from '../extension/core/local-agent.js';

test('Kakao action guards are validated before dispatch, and account writes are not commands', () => {
  for (const command of [
    { action: 'kakao-list', operation: 'delete' },
    { action: 'kakao-list', operation: 'page', page: 2 },
    { action: 'kakao-list', operation: 'open-card', index: -1, guard: 'observed' },
    { action: 'kakao-list', operation: 'page', page: '2', guard: 'observed' },
    { action: 'kakao-save' }
  ]) assert.throws(() => validateAgentCommand({ id: 'probe', ...command }));
  assert.equal(validateAgentCommand({ id: 'peek', action: 'kakao-list', operation: 'peek' }).operation, 'peek');
});

test('Kakao bridge waits for the new tab to commit and never attaches to a pending URL', async () => {
  const tab = { url: '', pendingUrl: 'https://map.kakao.com/', status: 'loading' };
  const api = { tabs: { get: async () => tab }, runtime: { getManifest: () => ({ version: '0.2.1' }) } };
  let waits = 0;
  const options = { provider: 'kakao', wait: async () => { waits++; tab.url = tab.pendingUrl; },
    request: async () => { assert.equal(tab.url, 'https://map.kakao.com/'); return { session: 'a'.repeat(64) }; } };
  await connectAgentSession(api, 42, options);
  tab.url = ''; tab.pendingUrl = 'https://example.org/';
  await assert.rejects(connectAgentSession(api, 42, options), /다른 사이트/);
  assert.equal(waits, 1);
});

test('Kakao bridge binds only the explicitly selected provider and tab', async () => {
  let url = 'https://map.kakao.com/'; const attaches = [];
  const api = { tabs: { get: async id => { assert.equal(id, 42); return { url }; } },
    runtime: { getManifest: () => ({ version: '0.1.0' }) } };
  const options = { provider: 'kakao', wait: async () => {}, request: async data => {
    attaches.push(data); return { session: 'a'.repeat(64) }; } };
  await connectAgentSession(api, 42, options);
  assert.deepEqual(attaches, [{ tabId: 42, version: '0.1.0', provider: 'kakao' }]);
  url = 'https://map.naver.com/'; await assert.rejects(connectAgentSession(api, 42, options), /다른 사이트/);
  assert.equal(attaches.length, 1);
});

test('Kakao commands target only the bound main frame; substituted tabs, URLs and cross-provider actions are ignored or rejected', async () => {
  let url = 'https://map.kakao.com/'; const targets = [];
  const api = { tabs: { get: async id => { assert.equal(id, 42); return { url }; } },
    scripting: { executeScript: async input => { targets.push(input.target);
      return [{ frameId: 0, result: { complete: false, list: { name: 'cuisine' } } }]; } } };
  const command = { id: 'peek', action: 'kakao-list', operation: 'peek', tabId: 999, url: 'https://other.example/' };
  const result = await executeAgentCommand(command, api, 42);
  assert.equal(result.complete, false); assert.deepEqual(targets, [{ tabId: 42, frameIds: [0] }]);
  await assert.rejects(executeAgentCommand({ id: 'naver', action: 'collect', category: 'cuisine' }, api, 42), /다른 사이트/);
  url = 'https://map.naver.com/'; await assert.rejects(executeAgentCommand(command, api, 42), /다른 사이트/);
  url = 'https://other.example/'; await assert.rejects(executeAgentCommand(command, api, 42), /다른 사이트/);
  assert.equal(targets.length, 1);
});

test('a tab navigation during a Kakao read cannot become a successful observation', async () => {
  let url = 'https://map.kakao.com/';
  const api = { tabs: { get: async () => ({ url }) }, scripting: { executeScript: async () => {
    url = 'https://other.example/'; return [{ frameId: 0, result: { complete: false } }];
  } } };
  await assert.rejects(executeAgentCommand({ id: 'read', action: 'kakao-list', operation: 'peek' }, api, 1), /주소가 바뀌었습니다/);
});

test('separating the observed Kakao tab cannot select arbitrary tabs, URLs or the browsing window', async () => {
  let windowId = 7; const created = [];
  const api = { tabs: { get: async id => { assert.equal(id, 42); return { url: 'https://map.kakao.com/', windowId }; } },
    scripting: { executeScript: async () => [{ frameId: 0, result: { guard: 'observed', provider: 'kakao' } }] },
    windows: { create: async options => { created.push(options); windowId = 9; return { id: 9 }; } } };
  const command = { id: 'window', action: 'kakao-list', operation: 'separate-window', guard: 'observed', tabId: 999, url: 'https://other.example/' };
  const result = await executeAgentCommand(command, api, 42);
  assert.equal(result.windowSeparated, true); assert.equal(result.originalWindowId, 7);
  assert.deepEqual(created, [{ tabId: 42, type: 'normal', focused: false, state: 'normal' }]);
  await assert.rejects(executeAgentCommand({ ...command, guard: 'stale' }, api, 42)); assert.equal(created.length, 1);
});

test('visibility diagnosis can reveal only the validated source window and stops before stale-source actions', async () => {
  const effects = [];
  const api = { tabs: { get: async id => { assert.equal(id, 42); return { url: 'https://map.kakao.com/', windowId: 7 }; },
    update: async (id, value) => effects.push(['tab', id, value]) },
    scripting: { executeScript: async () => [{ frameId: 0, result: { guard: 'observed', provider: 'kakao' } }] },
    windows: { update: async (id, value) => effects.push(['window', id, value]) } };
  const command = { id: 'reveal', action: 'kakao-list', operation: 'focus-window', guard: 'observed', windowId: 999 };
  await executeAgentCommand(command, api, 42);
  assert.deepEqual(effects, [['tab', 42, { active: true }], ['window', 7, { focused: true, state: 'normal' }]]);
  await assert.rejects(executeAgentCommand({ ...command, guard: 'stale' }, api, 42)); assert.equal(effects.length, 2);
});
