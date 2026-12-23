const names = { landmark: '기본 그룹', cuisine: 'cuisine', cafeteria: 'cafeteria', bar: 'bar' };
const normalizeAddress = value => value.replace(/\s*\([^()]*\)\s*$/, '').replace(/\s+/g, ' ').trim();
const signature = page => JSON.stringify([page.list, page.pagination,
  page.cards.map(card => [card.index, card.name, card.address, card.placeId, card.url])]);

function assertPage(page, job) {
  if (page?.kind !== 'kakao-saved-list-observation' || page.provider !== 'kakao' || !Array.isArray(page.cards) ||
      page.list?.name !== job.listName || page.list.filter !== '전체' || page.list.sort !== '이름순' ||
      !Number.isInteger(page.list.expectedCount) || page.list.expectedCount <= 0 ||
      typeof page.guard !== 'string' || !page.guard) throw Error('이름순으로 정렬한 대상 카카오 목록이 아닙니다.');
  if (job.expectedCount !== null && page.list.expectedCount !== job.expectedCount) throw Error('수집 중 목록의 전체 개수가 바뀌었습니다.');
  const numbers = page.pagination?.pageNumbers;
  if (!Array.isArray(numbers) || !numbers.length || numbers.some((n, i) => n !== i + 1) ||
      !numbers.includes(page.pagination.currentPage)) throw Error('전체 숫자 페이지 범위를 확인하지 못했습니다.');
  if (job.pageNumbers && JSON.stringify(numbers) !== JSON.stringify(job.pageNumbers)) throw Error('수집 중 페이지 범위가 바뀌었습니다.');
  if (!page.cards.length || page.cards.some((card, i) => card.index !== i || !card.name || !card.address)) throw Error('현재 페이지의 장소 정보가 불완전합니다.');
}

export function createKakaoCollection(id, category, now = new Date().toISOString()) {
  if (!/^[a-zA-Z0-9_-]{1,32}$/.test(id) || !Object.hasOwn(names, category)) throw Error('잘못된 카카오 수집 설정입니다.');
  return { version: 1, kind: 'kakao-collection', id, provider: 'kakao', category, listName: names[category],
    createdAt: now, status: 'new', expectedCount: null, pageNumbers: null, pages: {}, records: [],
    error: null, notesExcluded: true, enumerationComplete: false, syncReady: false };
}

// The adapter performs only observed UI actions. Persist after every accepted
// place and stop on the first error, preserving the checkpoint for diagnosis.
export async function collectKakaoList(job, adapter, { limit = Infinity, save = async () => {},
  now = () => new Date().toISOString(), shouldStop = () => false } = {}) {
  if (!job || job.kind !== 'kakao-collection' || !Object.hasOwn(names, job.category) || job.listName !== names[job.category] ||
      !(limit === Infinity || (Number.isInteger(limit) && limit > 0))) throw Error('카카오 수집 작업이 올바르지 않습니다.');
  const checkStop = () => { if (shouldStop()) throw Error('사용자 요청으로 수집을 중단했습니다.'); };
  const readPage = async () => { checkStop(); const page = await adapter.peek(); assertPage(page, job); return page; };
  const move = async (current, number) => {
    if (current.pagination.currentPage === number) return current;
    checkStop(); await adapter.page(current, number);
    const page = await readPage();
    if (page.pagination.currentPage !== number) throw Error('요청한 숫자 페이지로 전환되지 않았습니다.');
    return page;
  };
  job.status = 'collecting'; job.error = null; job.enumerationComplete = false; job.verification = null;
  try {
    let current = await readPage();
    job.expectedCount ??= current.list.expectedCount;
    job.pageNumbers ??= current.pagination.pageNumbers;
    if (job.records.length > job.expectedCount || new Set(job.records.map(r => r.placeId)).size !== job.records.length)
      throw Error('기존 수집 기록의 개수 또는 ID가 잘못되었습니다.');
    await save(job);
    let ordinal = 0;
    for (const pageNumber of job.pageNumbers) {
      current = await move(current, pageNumber);
      const fingerprint = signature(current), previous = job.pages[pageNumber];
      if (previous && previous.signature !== fingerprint) throw Error(`${pageNumber}페이지 내용이 이전 수집과 달라졌습니다.`);
      job.pages[pageNumber] ??= { signature: fingerprint, cards: current.cards, capturedAt: now() };
      await save(job);
      for (const card of current.cards) {
        checkStop();
        const existing = job.records[ordinal];
        ordinal++;
        if (existing) {
          if (existing.ordinal !== ordinal || existing.page !== pageNumber || existing.index !== card.index ||
              existing.name !== card.name || existing.listAddress !== card.address) throw Error('기존 기록과 현재 목록 순서가 다릅니다.');
          continue;
        }
        if (job.records.length >= limit) { job.status = 'sampled'; await save(job); return job; }
        await adapter.open(current, card.index);
        const read = await adapter.detail(current, card.index);
        const detail = read?.detail;
        if (read?.kind !== 'kakao-place-observation' || read.list?.name !== job.listName ||
            read.list.expectedCount !== job.expectedCount || read.list.sort !== '이름순' ||
            read.pagination?.currentPage !== pageNumber || read.selectedCard?.index !== card.index ||
            read.selectedCard.name !== card.name || read.selectedCard.address !== card.address ||
            detail?.source !== 'visible-kakao-place-infowindow' || detail.name !== card.name ||
            !/^[1-9]\d*$/.test(detail.placeId || '') || detail.url !== `https://place.map.kakao.com/${detail.placeId}` ||
            typeof detail.address !== 'string' || !detail.address.trim()) throw Error('선택 카드와 실제 장소 정보창의 연결을 확인하지 못했습니다.');
        if (normalizeAddress(card.address) !== normalizeAddress(detail.address)) throw Error(`${card.name}: 목록과 정보창의 주소가 다릅니다.`);
        if (job.records.some(record => record.placeId === detail.placeId)) throw Error(`${card.name}: 동일 장소 ID가 중복됐습니다.`);
        job.records.push({ ordinal, page: pageNumber, index: card.index, placeId: detail.placeId,
          name: detail.name, address: detail.address, listAddress: card.address, url: detail.url,
          country: 'UNKNOWN', capturedAt: now(), evidence: { source: detail.source,
            nameMatched: true, addressMatched: true, addressComparison: 'whitespace-and-final-parenthetical-only' } });
        await save(job);
      }
      current = await readPage();
      if (current.pagination.currentPage !== pageNumber || signature(current) !== fingerprint) throw Error('페이지 수집 직후 목록이 바뀌었습니다.');
    }
    if (job.records.length !== job.expectedCount || ordinal !== job.expectedCount) throw Error(`전체 ${job.expectedCount}개 중 ${job.records.length}개만 확인했습니다.`);
    // Independent list-only reread; no second traversal of all detail popups.
    let checked = 0;
    for (const pageNumber of job.pageNumbers) {
      current = await move(current, pageNumber);
      current = await readPage();
      if (current.pagination.currentPage !== pageNumber || signature(current) !== job.pages[pageNumber].signature)
        throw Error('최종 재조회에서 목록 내용이나 순서가 바뀌었습니다.');
      checked += current.cards.length;
    }
    if (checked !== job.expectedCount) throw Error('최종 페이지 재조회 개수가 일치하지 않습니다.');
    job.status = 'verified'; job.enumerationComplete = true; job.completedAt = now();
    job.verification = { method: 'card-infowindow-comparison-and-list-page-reread',
      matchedCount: job.records.length, uniqueIdCount: new Set(job.records.map(r => r.placeId)).size,
      listRereadCount: checked, orderMatchedCount: checked, detailRereadPerformed: false,
      verifiedAt: job.completedAt, accountVerified: false, listIdVerified: false };
    await save(job); return job;
  } catch (error) {
    job.status = 'failed'; job.error = error.message; job.enumerationComplete = false;
    await save(job); throw error;
  }
}
