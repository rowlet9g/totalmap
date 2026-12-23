import { LIST_NAMES } from './config.js';
import { parsePlaceLink } from './links.js';

const mapNames = { naver: 'navermap', kakao: 'kakaomap', google: 'googlemap' };
export function exportFilename(provider, category, date = new Date()) {
  if (!Object.hasOwn(mapNames, provider) || !Object.hasOwn(LIST_NAMES[provider], category)) throw Error('내보내기 분류가 잘못되었습니다.');
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const name = provider === 'naver' && category === 'landmark' ? 'myplace' : category;
  return `${mapNames[provider]}_${name}_${['year', 'month', 'day', 'hour', 'minute', 'second'].map(key => values[key]).join('_')}.json`;
}

function checkCollection(job) {
  if (!job?.list || job.status !== 'enumerated' || job.enumerationComplete !== true || job.limit !== null ||
    job.list.sort !== '장소명순' || job.error || job.pendingCards?.length || !Array.isArray(job.records) ||
    job.records.length !== job.list.expectedCount) throw Error('전체 개수·장소명순·오류 없는 수집을 먼저 확인해야 합니다.');
  if (new Set(job.records.map(record => record.placeId)).size !== job.records.length ||
    new Set(job.records.map(record => record.cardKey)).size !== job.records.length) throw Error('장소 ID 또는 카드 기록이 중복됩니다.');
  for (const record of job.records) {
    const place = parsePlaceLink(record.url), field = parsePlaceLink(record.fieldSourceUrl);
    if (!record.placeName?.trim() || !record.address?.trim() || record.nameEvidence !== 'detail-dom' ||
      record.addressEvidence !== 'detail-dom' || place?.provider !== 'naver' || place.id !== record.placeId ||
      field?.provider !== 'naver' || field.id !== record.placeId || record.listContext?.id !== job.list.id)
      throw Error('장소 ID·이름·주소·목록 문맥을 확인하지 못한 기록이 있습니다.');
  }
}

// Report only the fields used by full-pass verification, never private notes.
export function diagnoseCollectionDifferences(original, reread) {
  checkCollection(original); checkCollection(reread);
  if (original.id === reread.id || original.category !== reread.category ||
    ['id', 'name', 'sort', 'expectedCount'].some(key => original.list[key] !== reread.list[key]))
    throw Error('서로 다른 전체 작업의 동일한 목록만 진단할 수 있습니다.');
  const current = new Map(reread.records.map(record => [record.placeId, record]));
  const differences = [];
  for (const record of original.records) {
    const actual = current.get(record.placeId);
    if (!actual) { differences.push({ placeId: record.placeId, missingInReread: true }); continue; }
    const fields = {};
    for (const key of ['placeName', 'address', 'url', 'fieldSourceUrl', 'cardKey'])
      if (record[key] !== actual[key]) fields[key] = { original: record[key], reread: actual[key] };
    if (Object.keys(fields).length) differences.push({ placeId: record.placeId, fields });
  }
  return { originalJobId: original.id, rereadJobId: reread.id, count: original.records.length,
    differences, orderDifferences: original.records.flatMap((record, index) => record.placeId === reread.records[index]?.placeId ? [] :
      [{ ordinal: index + 1, originalId: record.placeId, rereadId: reread.records[index]?.placeId ?? null }]),
    addedIds: reread.records.filter(record => !original.records.some(old => old.placeId === record.placeId)).map(record => record.placeId) };
}

// A fresh second traversal is evidence; a test flag or a copied first pass isn't.
export function compareCollectionPasses(original, reread) {
  checkCollection(original); checkCollection(reread);
  if (original.id === reread.id || ['id', 'name', 'sort', 'expectedCount'].some(key => original.list[key] !== reread.list[key]))
    throw Error('서로 다른 재조회 작업의 동일한 목록을 비교해야 합니다.');
  const fresh = new Map(reread.records.map(record => [record.placeId, record]));
  for (const record of original.records) {
    const actual = fresh.get(record.placeId);
    if (!actual || ['placeName', 'address', 'url', 'fieldSourceUrl', 'cardKey'].some(key => record[key] !== actual[key]))
      throw Error(`재조회 대조 불일치: ${record.placeName} · ID ${record.placeId}`);
  }
  if (original.records.some((record, index) => record.placeId !== reread.records[index]?.placeId))
    throw Error('재조회 목록 순서 불일치: 두 전체 작업에서 실제 목록 순서를 다시 확인해야 합니다.');
  return { method: 'fresh-full-saved-list-and-detail-reread', originalJobId: original.id, rereadJobId: reread.id,
    comparedCount: original.records.length, matchedCount: original.records.length,
    orderMatchedCount: original.records.length, verifiedAt: new Date().toISOString(),
    scope: 'Saved-list order, count and each explicit place ID, name and address matched a second live detail traversal. Account identity and cross-service matching are not verified.' };
}

export function buildVerifiedExport(original, reread, exportedAt = new Date()) {
  const verification = compareCollectionPasses(original, reread);
  const category = Object.keys(LIST_NAMES.naver).find(key => LIST_NAMES.naver[key] === original.list.name);
  if (!category || original.category !== category || reread.category !== category) throw Error('목록과 내보내기 분류가 다릅니다.');
  return { filename: exportFilename('naver', category, exportedAt), document: { version: 1, kind: 'verified-saved-place-export',
    provider: 'naver', category: category === 'landmark' ? 'myplace' : category, exportedAt: exportedAt.toISOString(),
    timezone: 'Asia/Seoul', list: original.list, count: original.records.length, enumerationComplete: true,
    verification, accountVerified: false, syncReady: false,
    places: original.records.map((record, index) => ({ ordinal: index + 1, placeId: record.placeId, name: record.placeName,
      address: record.address, url: record.url, fieldSourceUrl: record.fieldSourceUrl, listId: original.list.id,
      country: record.country ?? 'UNKNOWN', capturedAt: record.capturedAt,
      recheckedAt: reread.records.find(value => value.placeId === record.placeId).capturedAt })) } };
}
