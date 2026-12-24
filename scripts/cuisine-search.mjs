import { readFile } from 'node:fs/promises';
import { selectCuisine } from '../extension/core/cuisine-pilot.js';
import { readLocalKey, planSearch, searchCuisine } from './kakao-local.mjs';

async function json(file) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch { throw Error('검증본 또는 상세 기록 파일을 확인하세요.'); }
}

async function evidenceFiles(args) {
  const evidence = {};
  while (args.length) {
    const flag = args.shift();
    if (flag === '--checkpoint' && !evidence.checkpoint && args.length) {
      evidence.checkpoint = await json(args.shift());
    } else if (flag === '--trial' && !evidence.trial) {
      const searchId = args.shift(), verifyId = args.shift();
      if (!/^trial-search-\d+$/.test(searchId) || !/^trial-verify-\d+$/.test(verifyId))
        throw Error('시험 검색 ID와 검증 ID가 필요합니다.');
      const result = name => json(new URL('../data/agent/results/' + name + '.json', import.meta.url));
      const search = (await result(searchId + '.started')).command;
      const verify = (await result(verifyId + '.started')).command;
      if (search?.id !== searchId || verify?.id !== verifyId) throw Error('시험 기록 ID 불일치');
      evidence.trial = { search, verify, report: await result(verifyId) };
    } else throw Error('상세 기록 옵션을 확인하세요.');
  }
  return evidence;
}

try {
  const [mode, file, range = '1', ...extra] = process.argv.slice(2);
  if (mode === '--check-key' && !file) {
    await readLocalKey();
    console.log('REST API 키 설정 형식 확인 완료 · 네트워크 요청 없음');
  } else {
    if (!['--plan', '--live'].includes(mode) || !file || !/^(?:only-)?[1-5]$/.test(range))
      throw Error('Usage: npm run search:cuisine -- <--plan|--live> <naver-export> [1-5|only-N] [--checkpoint file] [--trial search-id verify-id]');
    const source = await json(file);
    const evidence = await evidenceFiles(extra);
    const selected = selectCuisine(source, Number(range.at(-1)));
    if (selected.length !== Number(range.at(-1))) throw Error('검증본에 요청한 순번이 없습니다.');
    const places = range.startsWith('only-') ? selected.slice(-1) : selected;
    const result = mode === '--live' ? await searchCuisine(places, { key: await readLocalKey(), ...evidence }) :
      { kind: 'offline-plan', requests: 0, rows: planSearch(places), operations: [], syncReady: false };
    console.log(JSON.stringify(result, null, 2));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
