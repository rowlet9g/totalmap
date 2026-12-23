import test from 'node:test';
import assert from 'node:assert/strict';
import { exportFilename, buildVerifiedExport, compareCollectionPasses, diagnoseCollectionDifferences } from '../extension/core/export.js';

const first = () => ({ id: 'first', status: 'enumerated', enumerationComplete: true, category: 'landmark', limit: null,
  list: { id: 'folder', name: '내 장소', expectedCount: 2, sort: '장소명순' }, records: ['100', '200'].map(placeId =>
    ({ placeId, cardKey: `card-${placeId}`, placeName: `장소 ${placeId}`, address: `상세 주소 ${placeId}`,
      url: `https://map.naver.com/p/entry/place/${placeId}`, fieldSourceUrl: `https://map.naver.com/p/entry/place/${placeId}`,
      nameEvidence: 'detail-dom', addressEvidence: 'detail-dom', listContext: { id: 'folder' }, capturedAt: '2026-10-07T14:50:00Z' })) });
const second = original => ({ ...structuredClone(original), id: 'second' });

test('requested filenames use Seoul export time, midnight and provider/category translations', () => {
  const time = new Date('2026-10-07T14:57:02Z');
  assert.equal(exportFilename('naver', 'landmark', time), 'navermap_myplace_2026_10_07_23_57_02.json');
  assert.equal(exportFilename('naver', 'cuisine', time), 'navermap_cuisine_2026_10_07_23_57_02.json');
  assert.equal(exportFilename('kakao', 'bar', time), 'kakaomap_bar_2026_10_07_23_57_02.json');
  assert.equal(exportFilename('google', 'cafeteria', new Date('2026-10-07T15:00:00Z')), 'googlemap_cafeteria_2026_10_08_00_00_00.json');
  assert.throws(() => exportFilename('naver', '../../secret', time));
});

test('a full second pass compares every actual ID, name and address and preserves source order', () => {
  const original = first(), reread = second(original); const output = buildVerifiedExport(original, reread, new Date('2026-10-07T14:57:02Z'));
  assert.equal(output.document.count, 2); assert.equal(output.document.verification.matchedCount, 2);
  assert.equal(output.document.verification.orderMatchedCount, 2);
  assert.deepEqual(output.document.places.map(place => place.placeId), ['100', '200']);
  assert.equal(output.document.syncReady, false); assert.equal(output.document.accountVerified, false);
  assert.equal(output.document.category, 'myplace'); assert(!JSON.stringify(output).includes('notes'));
});

test('partial lists, missing fields, duplicate IDs, stale field URLs and mismatched second reads cannot export', () => {
  for (const mutate of [
    job => { job.enumerationComplete = false; }, job => { job.records.pop(); },
    job => { job.records[0].address = ''; }, job => { job.records[1].placeId = '100'; },
    job => { job.records[0].fieldSourceUrl = 'https://map.naver.com/p/entry/place/999'; },
    job => { job.records[0].placeName = '다른 장소'; }, job => { job.records[0].address = '바뀐 주소'; },
    job => { job.list.sort = '최신순'; }, job => { job.list.id = '다른 폴더'; }, job => { job.id = 'first'; },
  ]) { const original = first(), reread = second(original); mutate(reread); assert.throws(() => compareCollectionPasses(original, reread)); }
});

test('identical place sets with different observed list order cannot silently export', () => {
  const original = first(), reread = second(original); reread.records.reverse();
  assert.throws(() => buildVerifiedExport(original, reread), /목록 순서 불일치/);
  const diagnostic = diagnoseCollectionDifferences(original, reread);
  assert.equal(diagnostic.differences.length, 0);
  assert.deepEqual(diagnostic.orderDifferences, [
    { ordinal: 1, originalId: '100', rereadId: '200' }, { ordinal: 2, originalId: '200', rereadId: '100' },
  ]);
});

test('comparison diagnosis identifies changed verified fields without notes or weakening final verification', () => {
  const original = first(), reread = second(original);
  original.records[0].notes = 'private'; reread.records[0].memo = 'private';
  reread.records[0].address = '새 상세 주소';
  reread.records[1].fieldSourceUrl = 'https://pcmap.place.naver.com/restaurant/200/home';
  const result = diagnoseCollectionDifferences(original, reread);
  assert.equal(result.differences.length, 2);
  assert.deepEqual(result.differences[0], { placeId: '100', fields: { address: { original: '상세 주소 100', reread: '새 상세 주소' } } });
  assert.equal(result.differences[1].fields.fieldSourceUrl.reread, reread.records[1].fieldSourceUrl);
  assert(!JSON.stringify(result).includes('private'));
  assert.throws(() => buildVerifiedExport(original, reread));
  reread.list.id = 'unrelated'; assert.throws(() => diagnoseCollectionDifferences(original, reread));
  assert.throws(() => diagnoseCollectionDifferences(original, original));
});
