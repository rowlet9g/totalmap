import { buildVerifiedExport } from './export.js';
import { parsePlaceLink } from './links.js';

const text = value => typeof value === 'string' && value.trim().length > 0;
const normalized = value => value.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
// Retain building, branch, unit, and floor. A floor absent on one side is a mismatch.
export const addressKey = value => normalized(value).replace(/\s+\([가-힣]{2,}\d*(?:동|읍|면|리)\)$/, '')
  .replace(/\s*,\s*/g, ',').replace(/(^|[ ,])b(\d+)층(?=[ ,]|$)/g, '$1지하$2층');

export function savedCuisine(jobs) {
  const originals = jobs.filter(job => job.category === 'cuisine' && job.verificationJobId);
  if (!originals.length) return null;
  if (new Set(originals.map(job => job.list?.id)).size !== 1) throw Error('네이버 cuisine 폴더가 여러 개입니다. 검증본을 선택하세요.');
  const original = originals.at(-1);
  return buildVerifiedExport(original, jobs.find(job => job.id === original.verificationJobId)).document;
}

// The export attests to a past read, never to today's account, country or membership.
export function selectCuisine(doc, limit = 5) {
  const v = doc?.verification;
  if (!Number.isInteger(limit) || limit < 1 || limit > 5) throw Error('1~5개만 선택할 수 있습니다.');
  if (doc?.kind !== 'verified-saved-place-export' || doc.version !== 1 || doc.provider !== 'naver' ||
      doc.category !== 'cuisine' || doc.list?.name !== 'cuisine' || !text(doc.list.id) ||
      doc.enumerationComplete !== true || !Array.isArray(doc.places) || !doc.count ||
      doc.count !== doc.places.length || doc.list.expectedCount !== doc.count ||
      v?.method !== 'fresh-full-saved-list-and-detail-reread' || !text(v.originalJobId) || !text(v.rereadJobId) ||
      v.originalJobId === v.rereadJobId || [v.comparedCount, v.matchedCount, v.orderMatchedCount].some(n => n !== doc.count) ||
      new Set(doc.places.map(p => p?.placeId)).size !== doc.count)
    throw Error('네이버 cuisine 전체 검증본의 목록·개수·재조회 기록을 확인하세요.');
  return doc.places.slice(0, limit).map((p, i) => {
    if (p?.ordinal !== i + 1 || p.listId !== doc.list.id || !text(p.name) || !text(p.address) ||
        !text(p.placeId) || !/^[1-9]\d*$/.test(p.placeId) || ![p.url, p.fieldSourceUrl].every(url => {
          const ref = parsePlaceLink(url);
          return ref?.provider === 'naver' && ref.id === p.placeId;
        })) throw Error('선택한 장소와 원본의 ID·목록·상세 주소가 일치하지 않습니다.');
    return { placeId: p.placeId, name: p.name, address: p.address, country: p.country ?? 'UNKNOWN' };
  });
}

export function checkpointCards(job) {
  if (job?.kind !== 'kakao-collection' || job.provider !== 'kakao' || job.category !== 'cuisine' ||
      job.listName !== 'cuisine' || !job.pages || !Array.isArray(job.records)) throw Error('카카오 cuisine 기록이 필요합니다.');
  return Object.entries(job.pages).flatMap(([page, { cards }]) => cards.map(card => {
    const detail = job.records.find(r => r.page === Number(page) && r.index === card.index);
    if (!detail) return card;
    if (detail.name !== card.name || detail.listAddress !== card.address || detail.evidence?.nameMatched !== true ||
        detail.evidence.addressMatched !== true || detail.url !== 'https://place.map.kakao.com/' + detail.placeId ||
        addressKey(detail.address) !== addressKey(card.address))
      throw Error('카카오 목록과 상세 기록이 다릅니다.');
    return { name: detail.name, address: detail.address, placeId: detail.placeId, url: detail.url };
  }));
}

// A partial page is useful positive evidence. Its omissions have no write semantics.
export function compareCuisine(places, cards) {
  if (!Array.isArray(places) || places.length < 1 || places.length > 5 || !Array.isArray(cards) ||
      [...places, ...cards].some(p => !text(p?.name) || !text(p.address))) throw Error('장소 표본 또는 비교 카드가 잘못되었습니다.');
  const rows = places.map(source => {
    const candidates = [];
    if (source.country && !['UNKNOWN', 'KR'].includes(source.country)) return { source, status: 'excluded', candidates };
    for (const card of cards) {
      const sameName = normalized(source.name) === normalized(card.name);
      const sameAddress = addressKey(source.address) === addressKey(card.address);
      if (!sameName && !sameAddress) continue;
      const ref = parsePlaceLink(card.url);
      const placeId = ref?.provider === 'kakao' && ref.id === card.placeId && /^[1-9]\d*$/.test(ref.id) ? ref.id : null;
      candidates.push({ name: card.name, address: card.address, placeId, sameName, sameAddress });
    }
    const [one] = candidates;
    const status = !one ? 'search' : candidates.length !== 1 || !one.sameName || !one.sameAddress ? 'review'
      : one.placeId ? 'matched' : 'check-id';
    return { source, status, candidates };
  });
  for (const row of rows) {
    if (row.status === 'matched' && rows.some(other => other !== row &&
        other.candidates.some(c => c.placeId === row.candidates[0].placeId))) row.status = 'review';
  }
  return { kind: 'cuisine-preview', cardCount: cards.length, rows, syncReady: false, operations: [] };
}
