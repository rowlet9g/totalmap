import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { request as httpRequest } from 'node:http';
import { mkdtemp, writeFile, readFile, rm, rename } from 'node:fs/promises';
import { createAgentServer, writeAtomicJson } from '../scripts/agent-server.mjs';

test('transient Windows replacement locks retain the old complete JSON and retry only the same rename', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'totalmap-agent-test-'));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert(path.basename(root).startsWith('totalmap-agent-test-')); await rm(root, { recursive: true, force: true });
  });
  const file = path.join(root, 'progress.json');
  await writeFile(file, JSON.stringify({ count: 53 }));
  const sources = [], waits = [];
  await writeAtomicJson(file, { count: 54 }, {
    async renameFile(source, target) {
      assert.equal(target, file); sources.push(source);
      assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { count: 53 });
      if (sources.length < 3) throw Object.assign(Error('temporary lock'), { code: 'EPERM' });
      await rename(source, target);
    }, async delay(ms) { waits.push(ms); },
  });
  assert.equal(new Set(sources).size, 1); assert.deepEqual(waits, [50, 100]);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { count: 54 });
  for (const [code, expectedAttempts] of [['EPERM', 8], ['ENOSPC', 1]]) {
    let attempts = 0;
    await assert.rejects(writeAtomicJson(file, { count: 55 }, {
      async renameFile() { attempts++; throw Object.assign(Error(code), { code }); }, async delay() {},
    }), error => error.code === code);
    assert.equal(attempts, expectedAttempts);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { count: 54 });
  }
});

test('cached or stale attachments are offline until a fresh authenticated request, without replaying dispatched work', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'totalmap-agent-test-'));
  const directory = path.join(root, 'agent'), output = path.join(root, 'exports');
  let clockTime = Date.now();
  let server = await createAgentServer(directory, output, { now: () => clockTime });
  const listen = async () => { await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${server.address().port}`; };
  const close = async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); };
  t.after(async () => { await close();
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert(path.basename(root).startsWith('totalmap-agent-test-')); await rm(root, { recursive: true, force: true }); });
  let url = await listen();
  const health = async () => (await fetch(url + '/health')).json();
  assert.equal((await health()).connected, false);
  const attached = await (await fetch(url + '/attach', { method: 'POST',
    headers: { Origin: 'chrome-extension://' + 'e'.repeat(32), 'Content-Type': 'application/json' },
    body: JSON.stringify({ tabId: 42, version: '0.1.0' }) })).json();
  const headers = { Authorization: `Bearer ${attached.session}`, 'Content-Type': 'application/json' };
  await writeFile(path.join(directory, 'inbox', '001-status.json'), JSON.stringify({ id: '001-status', action: 'status' }));
  assert.equal((await (await fetch(url + '/next', { headers })).json()).command.id, '001-status');
  clockTime += 89999; assert.equal((await health()).connected, true);
  clockTime += 2;
  const stale = await health(); assert.equal(stale.connected, false); assert.equal(stale.attached, true);
  assert.equal(stale.current.commandId, '001-status');
  assert.equal((await fetch(url + '/next', { headers: { Authorization: 'Bearer wrong' } })).status, 403);
  assert.equal((await health()).connected, false);
  assert.equal((await fetch(url + '/report', { method: 'POST', headers,
    body: JSON.stringify({ commandId: '001-status', type: 'progress', count: 0 }) })).status, 200);
  assert.equal((await health()).connected, true);
  const started = await readFile(path.join(directory, 'results', '001-status.started.json'), 'utf8');
  await close(); server = await createAgentServer(directory, output, { now: () => clockTime }); url = await listen();
  const restarted = await health(); assert.equal(restarted.attached, true); assert.equal(restarted.connected, false);
  assert.equal(restarted.lastSeenAt, null);
  await writeFile(path.join(directory, 'inbox', '002-status.json'), JSON.stringify({ id: '002-status', action: 'status' }));
  assert.equal((await (await fetch(url + '/next', { headers })).json()).command.id, '002-status');
  assert.equal(await readFile(path.join(directory, 'results', '001-status.started.json'), 'utf8'), started);
});

test('authenticated extension requests work without Origin while attachment still requires a pinned extension origin', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'totalmap-agent-test-'));
  const directory = path.join(root, 'agent'), output = path.join(root, 'exports');
  const server = await createAgentServer(directory, output);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert(path.basename(root).startsWith('totalmap-agent-test-')); await rm(root, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${server.address().port}`;
  const origin = 'chrome-extension://' + 'c'.repeat(32);
  const attachment = { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tabId: 51, version: '0.1.0' }) };
  assert.equal((await fetch(url + '/attach', attachment)).status, 403);
  const attached = await fetch(url + '/attach', { ...attachment, headers: { ...attachment.headers, Origin: origin } });
  assert.equal(attached.status, 200); const { session } = await attached.json();
  const headers = { Authorization: `Bearer ${session}`, 'Content-Type': 'application/json' };
  assert.equal((await fetch(url + '/next')).status, 403);
  assert.equal((await fetch(url + '/next', { headers: { Authorization: 'Bearer wrong' } })).status, 403);
  assert.equal((await fetch(url + '/next', { headers: { ...headers, Origin: 'https://malicious.example' } })).status, 403);
  assert.equal((await fetch(url + '/next', { headers: { ...headers, Origin: 'chrome-extension://' + 'd'.repeat(32) } })).status, 403);
  assert.equal((await fetch(url + '/attach', { ...attachment, headers })).status, 403);
  const wrongHostStatus = await new Promise((resolve, reject) => {
    const request = httpRequest(url + '/next', { headers: { ...headers, Host: 'malicious.example' } }, response => {
      response.resume(); resolve(response.statusCode);
    });
    request.on('error', reject); request.end();
  });
  assert.equal(wrongHostStatus, 403);
  const command = { id: '002-status', action: 'status' };
  await writeFile(path.join(directory, 'inbox', command.id + '.json'), JSON.stringify(command));
  const next = await fetch(url + '/next', { headers });
  assert.equal(next.status, 200); assert.equal((await next.json()).command.id, command.id);
  const health = await (await fetch(url + '/health')).json();
  assert.equal(health.lastRequest.endpoint, '/next');
  assert.equal(health.lastRequest.hasOrigin, false); assert.equal(health.lastRequest.authorized, true);
  const reported = await fetch(url + '/report', { method: 'POST', headers,
    body: JSON.stringify({ commandId: command.id, type: 'completed', result: { tabId: 51 } }) });
  assert.equal(reported.status, 200);
  assert.equal(JSON.parse(await readFile(path.join(directory, 'results', command.id + '.json'))).type, 'completed');
});

test('loopback bridge authenticates the selected extension, dispatches once and writes only validated final exports', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'totalmap-agent-test-'));
  const directory = path.join(root, 'agent'), output = path.join(root, 'exports');
  const server = await createAgentServer(directory, output);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert(path.basename(root).startsWith('totalmap-agent-test-')); await rm(root, { recursive: true, force: true }); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const origin = 'chrome-extension://' + 'a'.repeat(32);
  const attach = await fetch(url + '/attach', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ tabId: 42, version: '0.1.0' }) });
  assert.equal(attach.status, 200); const { session } = await attach.json();
  const headers = { Origin: origin, Authorization: `Bearer ${session}`, 'Content-Type': 'application/json' };
  assert.equal((await fetch(url + '/next', { headers: { Origin: origin } })).status, 403);
  assert.equal((await fetch(url + '/next', { headers: { ...headers, Origin: 'https://malicious.example' } })).status, 403);
  assert.equal((await fetch(url + '/next', { headers: { ...headers, Origin: 'chrome-extension://' + 'b'.repeat(32) } })).status, 403);
  const command = { id: '001-export', action: 'export', jobId: 'verified' };
  await writeFile(path.join(directory, 'inbox', command.id + '.json'), JSON.stringify(command));
  const dispatched = await (await fetch(url + '/next', { headers })).json(); assert.equal(dispatched.command.id, command.id);
  const started = JSON.parse(await readFile(path.join(directory, 'results', command.id + '.started.json')));
  assert.equal(started.command.action, 'export');
  const filename = 'navermap_myplace_2026_10_07_23_57_02.json';
  const document = { kind: 'verified-saved-place-export', enumerationComplete: true, syncReady: false, count: 1,
    places: [{ placeId: '100', name: '검증 표본', address: '검증 주소' }], verification: { matchedCount: 1 } };
  const report = result => fetch(url + '/report', { method: 'POST', headers,
    body: JSON.stringify({ commandId: command.id, type: 'completed', result }) });
  assert.equal((await report({ filename: '../escape.json', document })).status, 400);
  assert.equal((await report({ filename, document: { ...document, count: 2 } })).status, 400);
  assert.equal((await report({ filename, document })).status, 200);
  assert.equal(JSON.parse(await readFile(path.join(output, filename))).count, 1);
  assert.equal((await report({ filename, document })).status, 400); // never overwrite
  const result = JSON.parse(await readFile(path.join(directory, 'results', command.id + '.json')));
  assert.equal(result.savedFile, filename); assert.equal(result.type, 'completed');
});
