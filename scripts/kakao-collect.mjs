import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createKakaoCollection, collectKakaoList } from '../extension/core/kakao-collection.js';
import { writeAtomicJson } from './agent-server.mjs';

const [category, jobId, requestedLimit = 'all'] = process.argv.slice(2);
const initial = createKakaoCollection(jobId, category);
const limit = requestedLimit === 'all' ? Infinity : Number(requestedLimit);
const base = path.resolve('data/agent');
const file = path.join(base, `kakao-${jobId}.json`);
let job;
try { job = JSON.parse(await fs.readFile(file, 'utf8')); }
catch (error) { if (error.code !== 'ENOENT') throw error; job = initial; }
if (job.id !== jobId || job.category !== category) throw Error('Checkpoint does not match request');
if (job.status === 'verified') throw Error('Already verified; do not recollect a completed job');
let interrupted = false, lastCount = -1;
process.on('SIGINT', () => { interrupted = true; });
const save = async value => {
  await writeAtomicJson(file, value);
  if (value.records.length !== lastCount && (value.records.length % 10 === 0 || value.records.length === limit)) {
    console.log(JSON.stringify({ status: value.status, count: value.records.length, expected: value.expectedCount }));
    lastCount = value.records.length;
  }
};
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const command = async (operation, observation, value) => {
  if (interrupted) throw Error('Interrupted before next UI command');
  const id = `kc-${jobId}-${randomUUID()}`;
  const instruction = { id, action: 'kakao-list', operation };
  if (observation) instruction.guard = observation.guard;
  if (operation === 'page') instruction.page = value;
  if (['open-card', 'detail'].includes(operation)) instruction.index = value;
  job.lastCommandId = id; await save(job);
  await fs.writeFile(path.join(base, 'inbox', `${id}.json`), JSON.stringify(instruction), { flag: 'wx' });
  for (let i = 0; i < 150; i++) {
    let report;
    try { report = JSON.parse(await fs.readFile(path.join(base, 'results', `${id}.json`), 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (report?.type === 'failed') throw Error(report.error);
    if (report?.type === 'completed') return report.result;
    await delay(200);
  }
  throw Error(`Command ${id} has no terminal response; do not replay it. Inspect before resuming.`);
};
if (job.lastCommandId) {
  let previous;
  try { previous = JSON.parse(await fs.readFile(path.join(base, 'results', `${job.lastCommandId}.json`), 'utf8')); } catch {}
  if (!['completed', 'failed'].includes(previous?.type)) throw Error('Previous command is unresolved; inspect before resuming');
}
const adapter = {
  peek: () => command('peek'),
  page: async (page, number) => { const result = await command('page', page, number); await delay(700); return result; },
  open: async (page, index) => { const result = await command('open-card', page, index); await delay(700); return result; },
  detail: (page, index) => command('detail', page, index),
};
try {
  await collectKakaoList(job, adapter, { limit, save, shouldStop: () => interrupted });
  console.log(JSON.stringify({ status: job.status, count: job.records.length, expected: job.expectedCount,
    checkpoint: file, verification: job.verification ?? null }));
} catch (error) { console.error(error.message); process.exitCode = 1; }
