import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, readFile, readdir, writeFile, rename } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import { validateAgentCommand } from '../extension/core/local-agent.js';

// Windows can briefly deny replacement while a reader or scanner holds the
// destination. Retry only that rename, retaining the old complete checkpoint.
export async function writeAtomicJson(file, value, { renameFile = rename,
  delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)) } = {}) {
  const temporary = file + `.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2));
  for (let attempt = 0; ; attempt++) {
    try { await renameFile(temporary, file); return; }
    catch (error) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt >= 7) throw error;
      await delay(50 * (attempt + 1));
    }
  }
}

export async function createAgentServer(directory = fileURLToPath(new URL('../data/agent/', import.meta.url)), exportDirectory = fileURLToPath(new URL('../exports/', import.meta.url)), { now = Date.now } = {}) {
  const base = path.resolve(directory), output = path.resolve(exportDirectory);
  for (const dir of [base, path.join(base, 'inbox'), path.join(base, 'results'), output]) await mkdir(dir, { recursive: true });
  const read = async file => { try { return JSON.parse(await readFile(file, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } };
  const atomic = writeAtomicJson;
  let connection = await read(path.join(base, 'connection.json'));
  const sent = new Set((await readdir(path.join(base, 'results'))).filter(name => name.endsWith('.started.json')).map(name => name.slice(0, -13)));
  let current = null, lastSeenAt = null, lastRequest = null;
  const timestamp = () => new Date(now()).toISOString();
  const health = () => {
    const lastSeenAgeMs = lastSeenAt === null ? null : now() - Date.parse(lastSeenAt);
    // A cached bearer attachment is not proof of a live extension page. This
    // reports bridge freshness only; it never marks a dispatched job terminal.
    return { kind: 'totalmap-agent-health', attached: Boolean(connection),
      connected: Boolean(connection && lastSeenAgeMs !== null && lastSeenAgeMs >= 0 && lastSeenAgeMs <= 90000),
      lastSeenAt, lastSeenAgeMs, current: current && { commandId: current.id, action: current.action },
      lastRequest, address: '127.0.0.1:47833' };
  };
  const next = async () => {
    for (const name of (await readdir(path.join(base, 'inbox'))).filter(value => /^[a-zA-Z0-9_-]{1,80}\.json$/.test(value)).sort()) {
      const id = name.slice(0, -5);
      if (sent.has(id)) continue;
      const command = validateAgentCommand(await read(path.join(base, 'inbox', name)));
      if (command.id !== id) throw Error('Command filename and id differ');
      sent.add(id); current = command;
      await atomic(path.join(base, 'results', `${id}.started.json`), { command, dispatchedAt: timestamp() });
      return command;
    }
    return null;
  };
  const server = http.createServer(async (req, res) => {
    const send = (status, value) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
    const origin = req.headers.origin ?? '';
    if (!['127.0.0.1', 'localhost'].includes(String(req.headers.host).split(':')[0])) { send(403, { error: 'Invalid host' }); return; }
    if (req.method === 'GET' && req.url === '/health' && !origin) { send(200, health()); return; }
    const acceptedOrigin = /^(chrome|whale)-extension:\/\/[a-p]{32}$/.test(origin) && (!connection || connection.origin === origin);
    const acceptedSession = Boolean(connection && req.headers.authorization === `Bearer ${connection.session}`);
    lastRequest = { method: req.method, endpoint: ['/attach', '/next', '/report'].includes(req.url) ? req.url : 'unknown',
      hasOrigin: Boolean(origin), authorized: false, at: timestamp() };
    // Extension-page GET fetches with host permission may omit Origin. After
    // attachment, only the already-issued bearer session can authorize these.
    // A supplied Origin must still match; attachment never accepts no Origin.
    if (origin && !acceptedOrigin) { send(403, { error: 'Invalid extension origin' }); return; }
    if (acceptedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    }
    if (req.method === 'OPTIONS') {
      if (!acceptedOrigin) { send(403, { error: 'Invalid extension origin' }); return; }
      send(204, null); return;
    }
    const attaching = req.method === 'POST' && req.url === '/attach';
    if (attaching && !acceptedOrigin) { send(403, { error: 'Invalid extension origin' }); return; }
    if (!attaching && !acceptedSession) { send(403, { error: 'Invalid session' }); return; }
    lastRequest.authorized = true;
    try {
      let body = null;
      if (req.method === 'POST') {
        const chunks = []; let size = 0;
        for await (const chunk of req) { size += chunk.length; if (size > 20000000) throw Error('Request too large'); chunks.push(chunk); }
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      }
      if (req.method === 'POST' && req.url === '/attach') {
        if (!Number.isInteger(body?.tabId) || body.tabId < 0) throw Error('Invalid tab');
        connection ??= { origin, session: randomBytes(32).toString('hex') };
        connection.tabId = body.tabId; connection.version = body.version; lastSeenAt = timestamp();
        if (body.provider === 'kakao' && /^[a-f0-9-]{36}$/.test(body.sync)) connection.sync = body.sync;
        else delete connection.sync;
        await atomic(path.join(base, 'connection.json'), connection);
        await atomic(path.join(base, 'health.json'), health());
        send(200, { session: connection.session }); return;
      }
      lastSeenAt = timestamp();
      if (req.method === 'GET' && req.url === '/next') {
        let command = await next();
        // Network completion drives the extension loop, instead of chaining
        // timers in a hidden browser page. Dispatched work is never replayed
        // merely because a response/observation times out.
        for (let i = 0; !command && !res.destroyed && i < 20; i++) {
          await new Promise(resolve => setTimeout(resolve, 1000)); command = await next();
        }
        if (!res.destroyed) send(200, { command });
      } else if (req.method === 'POST' && req.url === '/report') {
        if (!/^[a-zA-Z0-9_-]{1,80}$/.test(body?.commandId || '') || !['started', 'progress', 'completed', 'failed'].includes(body.type)) throw Error('Invalid report');
        const command = await read(path.join(base, 'inbox', `${body.commandId}.json`));
        if (!command || !sent.has(body.commandId)) throw Error('Unknown command');
        const report = { ...body, receivedAt: timestamp() };
        if (body.type === 'completed' && command.action === 'export') {
          const { filename, document } = body.result ?? {};
          if (!/^navermap_(myplace|cuisine|cafeteria|bar)_\d{4}(?:_\d{2}){5}\.json$/.test(filename || '') ||
            document?.kind !== 'verified-saved-place-export' || document.enumerationComplete !== true || document.syncReady !== false ||
            document.places?.length !== document.count || document.verification?.matchedCount !== document.count) throw Error('Invalid verified export');
          // No overwrite: the time is the actual export request's Seoul time.
          const destination = path.resolve(output, filename);
          if (path.dirname(destination) !== output) throw Error('Export path escapes output directory');
          await writeFile(destination, JSON.stringify(document, null, 2), { flag: 'wx' });
          report.savedFile = filename;
        }
        await atomic(path.join(base, 'results', `${body.commandId}.json`), report);
        if (['completed', 'failed'].includes(body.type) && current?.id === body.commandId) current = null;
        send(200, { accepted: true });
      } else send(404, { error: 'Unknown endpoint' });
      await atomic(path.join(base, 'health.json'), health());
    } catch (error) { if (!res.headersSent && !res.destroyed) send(400, { error: error.message }); }
  });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = await createAgentServer();
  server.listen(47833, '127.0.0.1', () => console.log('Totalmap local extraction agent: http://127.0.0.1:47833 (loopback only)'));
}
