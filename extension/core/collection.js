import { LIST_NAMES } from './config.js';

export function createCollection({ tabId, category = null, limit = 5, errorPolicy = 'continue', requiredSort = null }) {
  if (!Number.isInteger(tabId) || tabId < 0) throw Error('지도 탭 ID가 필요합니다.');
  if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 100000)) throw Error('수집 범위가 잘못되었습니다.');
  if (category && !Object.hasOwn(LIST_NAMES.naver, category)) throw Error('지원하지 않는 분류입니다.');
  if (!['stop', 'continue'].includes(errorPolicy)) throw Error('수집 오류 처리 방식이 잘못되었습니다.');
  if (requiredSort !== null && requiredSort !== '장소명순') throw Error('지원하지 않는 필수 정렬입니다.');
  return { version: 1, kind: 'naver-list-collection', id: crypto.randomUUID(), tabId, category, limit, errorPolicy, requiredSort,
    createdAt: new Date().toISOString(), status: 'paused', list: null, records: [], pendingCards: [], scrolls: 0,
    complete: false, enumerationComplete: false, accountVerified: false, error: null };
}

// Dependency-injected navigation loop. Checkpoint after EVERY successful detail read.
// Enumeration is separate from a verified account snapshot and never enables writes.
export async function collectNaverList(job, { panel, detail, persist, wait,
  shouldPause = () => false, progress = () => {} }) {
  // Old checkpoints remain usable. Pending diagnostic references are never IDs.
  job.pendingCards ??= [];
  const pending = new Map(job.pendingCards.map(value => [value.reference, value]));
  const checkpoint = async () => {
    job.pendingCards = [...pending.values()];
    job.updatedAt = new Date().toISOString();
    await persist(structuredClone(job));
    progress(job);
  };
  const verify = value => {
    if (value?.issue) throw Error(value.issue);
    if (!value?.list || !Array.isArray(value.cards) || !value.scroll) throw Error('목록 읽기 결과가 없습니다.');
    const observed = value.list;
    if (job.list && ['id', 'name', 'expectedCount', 'sort'].some(key => job.list[key] !== observed[key]))
      throw Error('수집 도중 목록·개수·정렬이 바뀌었습니다. 새 작업으로 시작하세요.');
    if (!Number.isSafeInteger(observed.expectedCount) || observed.expectedCount < 0 || observed.expectedCount > 100000)
      throw Error('목록 개수를 확정하지 못했습니다.');
    if (job.category && LIST_NAMES.naver[job.category] !== observed.name)
      throw Error('선택한 분류와 실제 목록 이름이 다릅니다.');
    if (job.requiredSort && observed.sort !== job.requiredSort) throw Error(`지도 목록을 ${job.requiredSort}으로 정렬한 뒤 시작해야 합니다.`);
    if (!Object.values(LIST_NAMES.naver).includes(observed.name)) throw Error('설정된 네 대상 목록에서만 수집할 수 있습니다.');
    const validCards = value.cards.filter(card => !card.issue);
    if (validCards.some(card => !card.key || !card.name) ||
      new Set(validCards.map(card => card.key)).size !== validCards.length)
      throw Error('같은 이름·주소의 카드가 중복되어 선택을 중단했습니다.');
    return value;
  };
  const observe = (value, action) => {
    job.lastPanel = { at: new Date().toISOString(), action, loadedCards: value.cards.length,
      domCardCount: value.domCardCount ?? null, unrenderedCardCount: value.unrenderedCardCount ?? null, scroll: value.scroll,
      cardIssues: value.cards.filter(card => card.issue).slice(0, 20) };
    job.loadingTrace ??= []; job.loadingTrace.push(job.lastPanel);
    if (job.loadingTrace.length > 12) job.loadingTrace.shift();
  };
  const hold = (card, code, reason, attempted = false) => {
    const reference = card.key ? `card:${card.key}` : `diagnostic:${card.issueKey}`;
    const previous = pending.get(reference);
    pending.set(reference, { reference, cardKey: card.key, name: card.name, listedAddress: card.listedAddress,
      observedIndex: card.index, code, reason, diagnostic: card.diagnostic ?? null,
      listId: job.list.id, firstSeenAt: previous?.firstSeenAt ?? new Date().toISOString(),
      lastSeenAt: new Date().toISOString(), attempts: (previous?.attempts || 0) + (attempted ? 1 : 0) });
  };
  const cardError = (code, message) => Object.assign(Error(message), { code });
  const recoverable = new Set(['CARD_DETAIL_UNAVAILABLE', 'CARD_DETAIL_MISMATCH', 'CARD_DUPLICATE_ID', 'CARD_SELECTION_CHANGED']);
  try {
    job.status = 'running'; job.error = null; job.currentCard = null; job.complete = false; job.enumerationComplete = false; job.scanReachedEnd = false;
    const initial = verify(await panel('peek', job.list));
    job.list ??= initial.list;
    if (job.records.length > job.list.expectedCount) throw Error('기록 수가 현재 목록 개수보다 많습니다.');
    await checkpoint();
    verify(await panel('rewind', job.list));
    await wait(750);
    const byKey = new Map(job.records.map(record => [record.cardKey, record]));
    const byId = new Map(job.records.map(record => [record.placeId, record]));
    if (byKey.size !== job.records.length || byId.size !== job.records.length) throw Error('기존 수집 기록에 중복이 있습니다.');
    const seen = new Set(), attempted = new Set();
    let stableEnd = 0, stalled = 0, loadingWaits = 0, lastEnd = '', previousId = null, steps = 0, retryPass = false;
    for (;;) {
      if (shouldPause()) { job.status = 'paused'; job.currentCard = null; await checkpoint(); return job; }
      if (++steps > Math.max(50, job.list.expectedCount * 8)) throw Error('목록 순회가 예상 범위를 초과했습니다. 기록을 보존하고 중단합니다.');
      const view = verify(await panel('peek', job.list));
      observe(view, 'peek');
      for (const card of view.cards) {
        if (card.issue) {
          hold(card, card.issueCode, card.issue);
          if (job.errorPolicy === 'stop') throw cardError(card.issueCode, card.issue);
        }
        else seen.add(card.key);
      }
      if (seen.size > job.list.expectedCount) throw Error('관측한 카드 수가 표시 개수를 초과했습니다.');
      if (job.limit !== null && job.records.length >= job.limit && job.records.length < job.list.expectedCount) {
        job.status = 'sampled'; job.currentCard = null; await checkpoint(); return job;
      }
      const card = view.cards.find(value => !value.issue && !byKey.has(value.key) && !attempted.has(value.key));
      if (card) {
        stableEnd = 0; stalled = 0; loadingWaits = 0; job.phase = retryPass ? 'retrying' : 'reading';
        job.currentCard = { name: card.name, key: card.key };
        await checkpoint();
        if (shouldPause()) continue;
        attempted.add(card.key);
        let record;
        try {
          verify(await panel('click', job.list, card));
          record = await detail(card, previousId);
          if (!record?.placeId || record.placeName !== card.name || !record.address || record.nameEvidence !== 'detail-dom' || record.addressEvidence !== 'detail-dom')
            throw cardError('CARD_DETAIL_MISMATCH', '선택한 카드와 상세 이름·주소의 일치를 확인하지 못했습니다.');
          if (byId.has(record.placeId)) throw cardError('CARD_DUPLICATE_ID', '서로 다른 카드가 같은 장소 ID를 가리킵니다. 임의로 합치지 않고 보류합니다.');
        } catch (error) {
          if (!recoverable.has(error.code)) throw error;
          // A navigation/permission/list failure remains fatal even when the
          // preceding detail failure could be confined to a single card.
          const after = verify(await panel('peek', job.list)); observe(after, 'peek');
          hold(card, error.code, error.message, true); job.currentCard = null;
          if (job.errorPolicy === 'stop') throw error;
          await checkpoint(); await wait(750); continue;
        }
        verify(await panel('peek', job.list));
        if (job.records.length >= job.list.expectedCount) throw Error('상세 기록 수가 목록 개수를 초과했습니다.');
        const captured = { ...record, cardKey: card.key, listedAddress: card.listedAddress,
          listContext: { id: job.list.id, name: job.list.name, sourceUrl: job.list.sourceUrl,
            evidence: 'selected-saved-card-and-detail' },
          country: 'UNKNOWN', membershipVerified: false, complete: false,
          capturedAt: new Date().toISOString() };
        job.records.push(captured); byKey.set(card.key, captured); byId.set(record.placeId, captured);
        pending.delete(`card:${card.key}`);
        previousId = record.placeId; job.currentCard = null;
        await checkpoint();
        await wait(750);
        continue;
      }
      const signature = JSON.stringify([view.scroll.top, view.scroll.height, view.cards.map(value => value.key ?? value.issueKey)]);
      stableEnd = view.scroll.atEnd && signature === lastEnd ? stableEnd + 1 : 0;
      stalled = signature === lastEnd ? stalled + 1 : 0;
      lastEnd = signature;
      if (!view.scroll.atEnd && stalled >= 6) throw Error('목록 스크롤이 진행되지 않습니다. 전체 수집으로 처리하지 않고 중단합니다.');
      const allObserved = job.records.length === job.list.expectedCount && seen.size === job.list.expectedCount &&
        job.records.every(record => seen.has(record.cardKey));
      if (stableEnd >= 3 && allObserved) {
        // Full independent real-ID/card coverage supersedes old, unidentified
        // diagnostics. An index alone never resolves a missing-card identity.
        // A resumed/retried read can append an earlier card after later ones.
        // Preserve the real final list order, never a local name collation or
        // the chronology of detail reads. Virtual lists use this full traversal.
        const orderedKeys = view.cards.length === job.list.expectedCount ? view.cards.map(card => card.key) : [...seen];
        job.records = orderedKeys.map(key => byKey.get(key));
        job.orderEvidence = { method: 'full-saved-list-traversal', count: orderedKeys.length,
          observedAt: new Date().toISOString() };
        pending.clear(); job.scanReachedEnd = true;
        job.status = 'enumerated'; job.enumerationComplete = true; job.currentCard = null; job.phase = 'finished';
        await checkpoint(); return job;
      }
      const sourceCovered = seen.size === job.list.expectedCount || view.cards.length === job.list.expectedCount;
      if (stableEnd >= 3 && sourceCovered && !allObserved) {
        if (!retryPass && [...pending.values()].some(value => value.cardKey && seen.has(value.cardKey))) {
          retryPass = true; job.phase = 'retrying'; job.retryPasses = (job.retryPasses || 0) + 1;
          attempted.clear(); stableEnd = 0; stalled = 0; loadingWaits = 0; lastEnd = '';
          observe(verify(await panel('rewind', job.list)), 'rewind');
          await checkpoint(); await wait(750); continue;
        }
        job.scanReachedEnd = true; job.status = 'needs-review'; job.currentCard = null; job.phase = 'finished';
        await checkpoint(); return job;
      }
      if (view.scroll.atEnd && !allObserved && !sourceCovered) {
        job.phase = 'waiting-for-more';
        if (++loadingWaits > 20)
          throw Error(`추가 로딩을 20회 재시도했지만 ${job.records.length}/${job.list.expectedCount}개만 확인했습니다. 기록은 보존했습니다. 결과 JSON에 스크롤 진단을 포함했습니다.`);
        job.loadingAttempts = (job.loadingAttempts || 0) + 1;
        observe(verify(await panel('load-more', job.list)), 'load-more');
        job.scrolls++;
        await checkpoint();
        // load-more already performs one leave/re-enter cycle in the browser
        // adapter. Let its request settle instead of issuing a second bottom.
        await wait(1000);
        continue;
      } else { job.phase = 'scrolling'; loadingWaits = 0; }
      // Once every real card is observed, no unseen interval remains to scan.
      // Still visit and repeatedly verify the actual end before completion.
      const nextAction = allObserved && !view.scroll.atEnd ? 'bottom' : 'advance';
      observe(verify(await panel(nextAction, job.list)), nextAction); job.scrolls++;
      await checkpoint();
      await wait(1000);
    }
  } catch (error) {
    job.status = 'failed'; job.error = error.message; job.complete = false; job.enumerationComplete = false;
    job.failure = { at: new Date().toISOString(), code: error.code ?? 'COLLECTION_ERROR', message: error.message,
      phase: job.phase ?? 'initializing', card: job.currentCard ?? null };
    await checkpoint(); return job;
  }
}
