import { readFile, writeFile, rename } from 'node:fs/promises';
import { validateAgentCommand } from '../extension/core/local-agent.js';
import { selectCuisine } from '../extension/core/cuisine-pilot.js';

// Only send a single explicit step. Never queue automatic retries of a click.
const [operation, placeId, ordinal, source] = process.argv.slice(2);
const file = name => new URL('../data/agent/' + name, import.meta.url);
const read = async path => JSON.parse(await readFile(path, 'utf8'));
const health = await read(file('health.json'));
const age = Date.now() - Date.parse(health.lastSeenAt);
if (!health.connected || !(age >= 0 && age < 55000) || health.current ||
    (await read(file('connection.json'))).version !== (await read(new URL('../extension/manifest.json', import.meta.url))).version)
  throw Error('최신 시험 연결이 없거나 작업 중입니다.');
const id = 'trial-' + operation + '-' + Date.now();
const command = operation === 'reload' ? { id, action: 'reload' } : { id, action: 'kakao-trial', operation };
if (!['status', 'reload'].includes(operation)) {
  command.run = (await read(file('trial-binding.json'))).run;
  command.expiresAt = Date.now() + 30000;
}
if (operation === 'search') {
  if (!source) throw Error('search <카카오 ID> <1~5 순번> <네이버 cuisine 검증본 경로>');
  const { name, address } = selectCuisine(await read(source), Number(ordinal)).at(-1);
  Object.assign(command, { placeId, name, address });
}
validateAgentCommand(command);
const temp = file('inbox/' + id + '.tmp');
await writeFile(temp, JSON.stringify(command), { flag: 'wx' });
await rename(temp, file('inbox/' + id + '.json'));
console.log(id);
for (let i = 0; i < 140; i++) {
  await new Promise(resolve => setTimeout(resolve, 250));
  let report;
  try { report = await read(file('results/' + id + '.json')); }
  catch (error) { if (error.code === 'ENOENT') continue; throw error; }
  if (report.type === 'failed') throw Error(report.error);
  if (report.type !== 'completed') continue;
  const { run, ...result } = report.result;
  if (operation === 'status') await writeFile(file('trial-binding.json'), JSON.stringify({ run }));
  console.log(JSON.stringify(result));
  process.exit(0);
}
throw Error('응답 미확인 · 재실행하지 말고 작업 기록을 확인하세요.');
