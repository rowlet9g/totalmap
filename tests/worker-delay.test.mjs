import test from 'node:test';
import assert from 'node:assert/strict';
import { handleMapDelay } from '../extension/core/worker-delay.js';

const request = { type: 'totalmap-map-delay', tabId: 42, milliseconds: 750 };
const sender = { id: 'this-extension' };
const makeApi = get => ({ runtime: { id: sender.id }, tabs: { get } });
function send(message, origin, api, delay) {
  return new Promise(resolve => assert.equal(handleMapDelay(message, origin, resolve, api, delay), true));
}

test('worker delay responds asynchronously and checks only the explicitly requested map before and after waiting', async () => {
  const checked = [], waited = [];
  const api = makeApi(async id => { checked.push(id); return { url: 'https://map.naver.com/p/favorite' }; });
  const response = await send(request, sender, api, async ms => { waited.push(ms); });
  assert.deepEqual(checked, [42, 42]); assert.deepEqual(waited, [750]);
  assert.equal(response.kind, 'totalmap-delay-complete'); assert.equal(response.tabId, 42);
  assert.equal(response.milliseconds, 750); assert(Number.isFinite(response.elapsedMs));
});

test('unrelated messages are ignored and foreign senders or unbounded requests cannot inspect tabs or schedule work', async () => {
  const api = makeApi(async () => assert.fail('Invalid request must not inspect a tab'));
  const wait = async () => assert.fail('Invalid request must not schedule work');
  assert.equal(handleMapDelay({ type: 'other' }, sender, () => assert.fail('Unrelated message'), api, wait), false);
  for (const [message, origin] of [[request, { id: 'foreign-extension' }], [request, null],
    ...[-1, 2001, 1.5, '750', undefined].map(milliseconds => [{ ...request, milliseconds }, sender]),
    ...[-1, 1.5, '42', undefined].map(tabId => [{ ...request, tabId }, sender])]) {
    assert.equal((await send(message, origin, api, wait)).kind, 'totalmap-delay-error');
  }
});

test('closed, frozen or replaced source tabs stop a worker delay and never return success', async () => {
  for (const state of [{ url: 'https://unrelated.example/' }, { url: 'https://map.naver.com/', frozen: true },
    { url: 'https://map.naver.com/', discarded: true }, null]) {
    let reads = 0;
    const api = makeApi(async () => ++reads === 1 ? { url: 'https://map.naver.com/' } : state);
    const result = await send(request, sender, api, async () => {});
    assert.equal(result.kind, 'totalmap-delay-error'); assert.equal(reads, 2);
  }
  const closed = makeApi(async () => { throw Error('No such tab'); });
  assert.equal((await send(request, sender, closed, async () => assert.fail('Closed source'))).kind, 'totalmap-delay-error');
});
