import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { addressKey, checkpointCards } from '../extension/core/cuisine-pilot.js';
import { parsePlaceLink } from '../extension/core/links.js';

const keyFile = new URL('../data/kakao-local.env', import.meta.url);
const endpoint = 'https://dapi.kakao.com/v2/local/search/keyword.json';
const regions = new Map([
  '서울특별시', '부산광역시', '대구광역시', '인천광역시', '광주광역시', '대전광역시', '울산광역시',
  '세종특별자치시', '경기도', '강원특별자치도', '전북특별자치도', '제주특별자치도',
].map(name => [name, name.slice(0, 2)]));
for (const [name, short] of Object.entries({ 강원도: '강원', 제주도: '제주', 충청북도: '충북', 충청남도: '충남',
  전라북도: '전북', 전라남도: '전남', 경상북도: '경북', 경상남도: '경남' })) regions.set(name, short);
for (const short of [...regions.values()]) regions.set(short, short);
const compact = value => value.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
const address = value => addressKey(value).replace(/^\S+/, part => regions.get(part) ?? part);
const validKey = key => typeof key === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(key);

export async function readLocalKey() {
  let key = process.env.KAKAO_REST_API_KEY;
  if (!key) {
    try { key = parseEnv(await readFile(keyFile, 'utf8')).KAKAO_REST_API_KEY; }
    catch { throw Error('data/kakao-local.env 설정 파일을 확인하세요.'); }
  }
  if (!validKey(key)) throw Error('KAKAO_REST_API_KEY 설정을 확인하세요.');
  return key;
}

export function planSearch(places) {
  if (!Array.isArray(places) || places.length < 1 || places.length > 5) throw Error('검색 범위는 1~5곳입니다.');
  return places.map(({ placeId, name, address: raw, country }) => {
    const source = { placeId, name, address: raw };
    if (!['KR', 'UNKNOWN'].includes(country)) return { source, status: 'excluded' };
    const [region, district, ...rest] = address(raw).split(' ');
    if (!regions.has(region) || !district || !rest.length || !name.trim() || name.length > 150)
      return { source, status: 'review', reason: 'unconfirmed-region-or-name' };
    // Keep street, floor, user notes, folder IDs and account data off the wire.
    const locality = /^[가-힣]+[시군구읍면]$/.test(district) ? region + ' ' + district : region;
    return { source, status: 'planned', query: locality + ' ' + name.trim() };
  });
}

async function lookup(query, key, request) {
  const url = new URL(endpoint);
  url.search = new URLSearchParams({ query, size: '15', page: '1' });
  let response;
  try {
    response = await request(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { Authorization: 'KakaoAK ' + key } });
  } catch { throw Error('카카오 Local 연결 실패 또는 시간 초과'); }
  if (!response.ok) {
    const reason = { 400: '검색 조건', 401: 'REST API 키', 403: '카카오맵 사용 설정·앱 권한·허용 IP',
      429: '쿼터 또는 호출 빈도' }[response.status] ?? '서비스 상태';
    throw Error('카카오 Local HTTP ' + response.status + ' · ' + reason + ' 확인 필요');
  }
  let payload;
  try { payload = await response.json(); } catch { throw Error('카카오 Local JSON 응답 오류'); }
  const { meta, documents } = payload ?? {};
  if (!Array.isArray(documents) || documents.length > 15 || typeof meta?.is_end !== 'boolean' ||
      !Number.isSafeInteger(meta.total_count) || meta.total_count < documents.length ||
      !Number.isSafeInteger(meta.pageable_count) || meta.pageable_count < documents.length ||
      meta.pageable_count > meta.total_count) throw Error('카카오 Local 검색 응답 형식 오류');
  return { documents, complete: meta.is_end && meta.total_count === documents.length };
}

// Only a trailing floor list on an otherwise identical numbered address can
// explain an omission. Never drop unit numbers, buildings or a conflicting floor.
function floorOmitted(full, base) {
  return /\s\d+(?:-\d+)?$/.test(base) && full.startsWith(base + ' ') &&
    /^(?:지하)?\d+층(?:,(?:지하)?\d+층)*$/.test(full.slice(base.length + 1));
}

export function detailEvidence({ checkpoint, trial } = {}) {
  const details = checkpoint ? checkpointCards(checkpoint).filter(c => c.placeId)
    .map(({ placeId, name, address }) => ({ placeId, name, address, origin: 'checkpoint' })) : [];
  if (trial) {
    const { search, verify, report } = trial;
    if (search?.action !== 'kakao-trial' || search.operation !== 'search' ||
        verify?.action !== 'kakao-trial' || verify.operation !== 'verify' ||
        !search.run || search.run !== verify.run || !verify.id || report?.commandId !== verify.id ||
        report.type !== 'completed' || report.result?.phase !== 'saved' || report.result.group !== 'cuisine' ||
        report.result.placeId !== search.placeId || !search.name?.trim() || !search.address?.trim())
      throw Error('동일한 시험의 검색 및 저장 확인 기록이 필요합니다.');
    details.push({ placeId: search.placeId, name: search.name, address: search.address, origin: 'trial' });
  }
  return details;
}

function match(source, { documents, complete }, details) {
  const candidates = [];
  const original = address(source.address);
  for (const doc of documents) {
    const ref = parsePlaceLink(doc?.place_url);
    if (ref?.provider !== 'kakao' || ref.id !== doc.id || !/^[1-9]\d{0,16}$/.test(doc.id) ||
        typeof doc.place_name !== 'string' || !doc.place_name.trim() ||
        typeof doc.address_name !== 'string' || typeof doc.road_address_name !== 'string')
      throw Error('카카오 Local 장소 ID·링크·주소 형식 오류');
    const addresses = [doc.road_address_name, doc.address_name].filter(a => a.trim());
    const exact = addresses.find(a => address(a) === original);
    const building = addresses.find(a => floorOmitted(original, address(a)) || floorOmitted(address(a), original));
    const sameName = compact(doc.place_name) === compact(source.name);
    if (!sameName && !exact && !building) continue;
    const known = details.filter(d => d.placeId === ref.id);
    const confirmed = known.find(d => compact(d.name) === compact(source.name) && address(d.address) === original);
    const conflict = known.some(d => compact(d.name) !== compact(doc.place_name) ||
      (address(d.address) !== original && !floorOmitted(address(d.address), original) &&
       !floorOmitted(original, address(d.address))));
    const candidate = { placeId: ref.id, name: doc.place_name, address: exact || building || addresses[0] || '',
      url: ref.url, sameName, sameAddress: Boolean(exact), floorOmitted: Boolean(!exact && building) };
    if (known.length) candidate.idSeenIn = [...new Set(known.map(d => d.origin))];
    if (conflict) candidate.conflictingDetail = true;
    if (!exact && building && sameName && !conflict && confirmed && floorOmitted(original, address(building))) {
      candidate.detailAddress = confirmed.address;
      candidate.detailSource = confirmed.origin;
    }
    candidates.push(candidate);
  }
  if (!complete) return { status: 'review', reason: 'partial-results', candidates };
  if (!documents.length) return { status: 'not-found', candidates };
  if (candidates.length !== 1)
    return { status: 'review', reason: 'ambiguous-or-different', candidates };
  const [one] = candidates;
  if (!one.sameName) return { status: 'review', reason: 'name-difference', candidates };
  if (one.conflictingDetail) return { status: 'review', reason: 'conflicting-detail', candidates };
  if (one.sameAddress) return { status: 'matched', evidence: 'api', candidates };
  if (one.detailSource) return { status: 'matched', evidence: one.detailSource, candidates };
  return { status: 'review', reason: one.floorOmitted ? 'missing-floor' : 'address-difference', candidates };
}

export async function searchCuisine(places, { key, request = fetch, checkpoint, trial } = {}) {
  if (!validKey(key)) throw Error('KAKAO_REST_API_KEY 설정을 확인하세요.');
  const rows = planSearch(places);
  const details = detailEvidence({ checkpoint, trial });
  const queries = new Map();
  for (const row of rows) {
    if (!row.query) continue;
    if (!queries.has(row.query)) queries.set(row.query, await lookup(row.query, key, request));
    Object.assign(row, match(row.source, queries.get(row.query), details));
  }
  for (const row of rows) {
    if (row.status === 'matched' && rows.some(other => other !== row &&
        other.candidates?.some(c => c.placeId === row.candidates[0].placeId))) {
      row.status = 'review';
      delete row.evidence;
      row.reason = 'shared-kakao-id';
    }
  }
  return { kind: 'kakao-local-preview', requests: queries.size, rows, operations: [], syncReady: false };
}
