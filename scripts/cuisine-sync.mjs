import { readFile, writeFile, rename } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { selectCuisine } from '../extension/core/cuisine-pilot.js';
import { validateCuisineSync } from '../extension/core/cuisine-sync.js';
import { detailEvidence, readLocalKey, searchCuisine } from './kakao-local.mjs';

const file = name => new URL('../data/agent/' + name, import.meta.url);
const read = async path => JSON.parse(await readFile(path, 'utf8'));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

export function pilotItems(preview, evidence) {
  const details = detailEvidence(evidence);
  const items = preview.rows.map(({ source, status, candidates }) => {
    const sourceId = source.placeId;
    if (status !== 'matched' || candidates.length !== 1) return { sourceId, mode: 'review' };
    const { placeId, name } = candidates[0];
    const prior = details.filter(d => d.placeId === placeId && d.name === name);
    const trial = prior.find(d => d.origin === 'trial');
    if (trial && trial.name === source.name && trial.address === source.address)
      return { sourceId, placeId, name, addresses: [source.address], mode: 'add' };
    const saved = prior.find(d => d.origin === 'checkpoint');
    if (!saved) return { sourceId, mode: 'review' };
    return { sourceId, placeId, name, addresses: [...new Set([saved.address, source.address])], mode: 'check' };
  });
  if (items.length !== 5 || items.filter(r => r.mode === 'add').length !== 1 ||
      items.filter(r => r.mode === 'check').length !== 3)
    throw Error('이전 시험 1곳과 카카오 기록 3곳의 일치 조건이 바뀌었습니다. 저장을 중지합니다.');
  return items;
}

async function bridge() {
  const health = await read(file('health.json')), conn = await read(file('connection.json'));
  const age = Date.now() - Date.parse(health.lastSeenAt);
  if (conn.version !== '0.3.0' || !conn.sync || health.current || !health.connected || !(age >= 0 && age < 55000))
    throw Error('Whale에서 cuisine 5곳 자동 동기화 시험을 연결하세요.');
  return conn.sync;
}

async function dispatch(run, items, pass) {
  if (await bridge() !== run) throw Error('시험 연결이 바뀌었습니다.');
  const id = 'cuisine-sync-' + Date.now() + '-' + pass;
  const command = { id, action: 'cuisine-sync', run, items, pass, expiresAt: Date.now() + 240000 };
  validateCuisineSync(command);
  const tmp = file('inbox/' + id + '.tmp');
  await writeFile(tmp, JSON.stringify(command), { flag: 'wx' });
  await rename(tmp, file('inbox/' + id + '.json'));
  console.log(id);
  const output = file('results/' + id + '.json');
  let last;
  while (Date.now() < command.expiresAt + 5000) {
    await wait(500);
    let report;
    try { report = await read(output); }
    catch (e) { if (e.code === 'ENOENT') continue; throw e; }
    if (report.commandId !== id) throw Error('결과 ID 불일치');
    if (report.type === 'failed') throw Error(report.error);
    if (report.type === 'completed') return report.result;
    if (report.type === 'progress' && last !== report.receivedAt) {
      last = report.receivedAt;
      console.log(pass, report.count, report.status);
    }
  }
  throw Error('응답 미확인 · 저장 재시도 금지');
}

export async function runPilot({ places, evidence, key, request, run, send = dispatch, readOnly = false }) {
  const preview = await searchCuisine(places, { ...evidence, key, request });
  const items = pilotItems(preview, evidence);
  if (readOnly) for (const item of items) if (item.mode === 'add') item.mode = 'check';
  return executePasses(run, items, preview.requests, send);
}

export async function executePasses(run, items, requests, send = dispatch) {
  const first = await send(run, items, 1);
  if (first.pass !== 1 || first.review !== 1 || first.existing + first.added !== 4)
    throw Error('첫 번째 실행의 소속 확인 실패');
  const second = await send(run, items.map(i => i.mode === 'add' ? { ...i, mode: 'check' } : i), 2);
  if (second.pass !== 2 || second.added !== 0 || second.existing !== 4 || second.review !== 1 ||
      first.total !== second.total || !first.rows.every(r => second.rows.some(other =>
        other.sourceId === r.sourceId && other.placeId === r.placeId &&
        other.status === (r.status === 'review' ? 'review' : 'existing'))))
    throw Error('재실행 검증에 실패했습니다.');
  return { requests, first, second };
}

async function main() {
  const [source, history, searchId, verifyId, flag, ...extra] = process.argv.slice(2);
  if (!['--apply-one','--verify-existing'].includes(flag) || extra.length || !/^trial-search-\d+$/.test(searchId) ||
      !/^trial-verify-\d+$/.test(verifyId)) throw Error('검증본 수집본 검색ID 확인ID 뒤에 --apply-one 또는 --verify-existing을 지정하세요.');
  const run = await bridge();
  const checkpoint = await read(history);
  const command = async id => (await read(file('results/' + id + '.started.json'))).command;
  const trial = { search: await command(searchId), verify: await command(verifyId),
    report: await read(file('results/' + verifyId + '.json')) };
  if (trial.search.id !== searchId || trial.verify.id !== verifyId) throw Error('시험 기록 불일치');
  const places = selectCuisine(await read(source));
  const summary = await runPilot({ places, evidence: { checkpoint, trial }, run, key: await readLocalKey(),
    readOnly: flag === '--verify-existing' });
  const name = 'cuisine-sync-' + Date.now() + '.json';
  await writeFile(file(name), JSON.stringify(summary, null, 2), { flag: 'wx' });
  console.log(name, JSON.stringify(summary));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
