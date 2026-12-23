import { readFile } from 'node:fs/promises';
import { selectCuisine, checkpointCards, compareCuisine } from '../extension/core/cuisine-pilot.js';

const [naver, kakao, limit = '5'] = process.argv.slice(2);
if (!naver || !kakao) throw Error('Usage: node scripts/cuisine-preview.mjs <naver-export> <kakao-checkpoint> [1-5]');
const [source, target] = await Promise.all([naver, kakao].map(async file => JSON.parse(await readFile(file, 'utf8'))));
const result = compareCuisine(selectCuisine(source, Number(limit)), checkpointCards(target));
console.log(JSON.stringify({ ...result, evidence: 'offline-checkpoint', expectedCards: target.expectedCount }, null, 2));
