import test from 'node:test';
import assert from 'node:assert/strict';
import { createCollection, collectNaverList } from '../extension/core/collection.js';

const list = { id: '33333333333333333333333333333333', name: 'cuisine', expectedCount: 8, sort: '최신순',
  sourceUrl: 'https://pages.map.naver.com/save-pages/pc/detail-list/33333333333333333333333333333333' };
const cards = Array.from({ length: 8 }, (_, i) => ({ index: i, key: `card-${i}`, name: `식당 ${i}`, listedAddress: `지번 주소 ${i}` }));
function adapter(options = {}) {
  let page = 0, paused = false, loadingRetries = 0; const saved = [], clicked = [], reads = new Map();
  const deps = {
    async panel(action, expected, card) {
      if (action === 'rewind') page = 0;
      if (action === 'advance') page = Math.min(options.noLoading ? 0 : 2, page + 1);
      if (action === 'load-more') {
        loadingRetries++;
        if (options.loadAfter && loadingRetries >= options.loadAfter) page = 2;
      }
      if (action === 'bottom' && !options.loadAfter && !options.noLoading) page = 2;
      if (action === 'click') clicked.push(card.key);
      // Virtualized, overlapping windows. DOM card indices are reused on every page.
      const visible = cards.slice(options.loadAfter ? 0 : page * 3, options.loadAfter && page === 2 ? 8 : page * 3 + 4).map((value, index) => ({ ...value, index }));
      return { list: { ...list, ...(options.changeAfter && clicked.length >= options.changeAfter ? options.changedList : {}) },
        cards: visible, scroll: { top: page * 300, height: options.noLoading ? 400 : 1000, viewport: 400,
          atEnd: options.stuck ? false : options.noLoading || page === 2 } };
    },
    async detail(card) {
      if (options.failAt === card.key) throw Error('상세 읽기 실패');
      reads.set(card.key, (reads.get(card.key) || 0) + 1);
      if (options.holdAt === card.key || (options.failOnceAt === card.key && reads.get(card.key) === 1))
        throw Object.assign(Error('이 카드의 상세 필드 미확인'), { code: 'CARD_DETAIL_UNAVAILABLE' });
      return { placeId: options.duplicateId ? '100' : String(100 + Number(card.key.split('-')[1])),
        placeName: options.wrongName ? '다른 장소' : card.name, address: `도로명 주소 ${card.key}`,
        nameEvidence: 'detail-dom', addressEvidence: 'detail-dom', url: 'https://map.naver.com/p/entry/place/100' };
    },
    async persist(value) { saved.push(structuredClone(value)); if (options.pauseAt && value.records.length >= options.pauseAt) paused = true; },
    async wait() {}, shouldPause: () => paused,
  };
  return { deps, saved, clicked };
}

test('one start traverses overlapping virtual windows and checkpoints all records without enabling sync', async () => {
  const job = createCollection({ tabId: 1, category: 'cuisine', limit: null }); const fake = adapter();
  await collectNaverList(job, fake.deps);
  assert.equal(job.status, 'enumerated'); assert.equal(job.records.length, 8); assert.equal(job.enumerationComplete, true);
  assert.equal(fake.clicked.length, 8); assert.equal(new Set(fake.clicked).size, 8); assert(job.scrolls > 0);
  assert.equal(job.complete, false); assert.equal(job.accountVerified, false);
  assert(job.records.every(record => record.complete === false && record.country === 'UNKNOWN' && record.membershipVerified === false));
  assert.equal(job.records[0].listContext.id, list.id);
  for (let length = 1; length <= 8; length++) assert(fake.saved.some(value => value.records.length === length));
});

test('strict extraction stops on the first detail error and preserves the prefix instead of skipping or retrying', async () => {
  const job = createCollection({ tabId: 1, category: 'cuisine', limit: null, errorPolicy: 'stop' });
  const fake = adapter({ holdAt: 'card-2' }); await collectNaverList(job, fake.deps);
  assert.equal(job.status, 'failed'); assert.equal(job.records.length, 2); assert.equal(job.pendingCards.length, 1);
  assert.deepEqual(fake.clicked, ['card-0', 'card-1', 'card-2']); assert.equal(job.retryPasses, undefined);
  assert.equal(job.failure.code, 'CARD_DETAIL_UNAVAILABLE'); assert.equal(job.enumerationComplete, false);
});

test('strict extraction rejects unreadable cards and latest-first ordering before accepting a place', async () => {
  const job = createCollection({ tabId: 1, limit: null, errorPolicy: 'stop' }); const fake = adapter();
  const originalPanel = fake.deps.panel;
  fake.deps.panel = async (...args) => { const view = await originalPanel(...args);
    view.cards[2] = { ...view.cards[2], key: null, issueKey: 'bad', issueCode: 'CARD_NAME_UNAVAILABLE', issue: '이름 미확인' }; return view; };
  await collectNaverList(job, fake.deps); assert.equal(job.status, 'failed'); assert.equal(job.records.length, 0);
  assert.equal(fake.clicked.length, 0); assert.equal(job.pendingCards[0].code, 'CARD_NAME_UNAVAILABLE');
  const ordered = createCollection({ tabId: 1, limit: null, errorPolicy: 'stop', requiredSort: '장소명순' }); const latest = adapter();
  await collectNaverList(ordered, latest.deps); assert.equal(ordered.status, 'failed'); assert.match(ordered.error, /장소명순/);
  assert.equal(latest.clicked.length, 0);
});

test('five automatic samples can be expanded to full collection without collecting them again', async () => {
  const job = createCollection({ tabId: 1, category: 'cuisine' }); const first = adapter();
  await collectNaverList(job, first.deps); assert.equal(job.status, 'sampled'); assert.equal(job.records.length, 5);
  assert.equal(job.enumerationComplete, false);
  const restored = structuredClone(first.saved.at(-1)); restored.limit = null; const second = adapter();
  await collectNaverList(restored, second.deps);
  assert.equal(restored.status, 'enumerated'); assert.equal(second.clicked.length, 3); assert.equal(restored.records.length, 8);
});

test('pause and interruption resume from saved records, preserving source folder', async () => {
  const job = createCollection({ tabId: 1, limit: null }); const first = adapter({ pauseAt: 2 });
  await collectNaverList(job, first.deps); assert.equal(job.status, 'paused'); assert.equal(job.records.length, 2);
  const restored = structuredClone(first.saved.at(-1)); const failure = adapter({ failAt: 'card-4' });
  await collectNaverList(restored, failure.deps); assert.equal(restored.status, 'failed'); assert.equal(restored.records.length, 4);
  const final = structuredClone(failure.saved.at(-1)); const success = adapter(); await collectNaverList(final, success.deps);
  assert.equal(final.records.length, 8); assert.equal(success.clicked.length, 4); assert.equal(final.status, 'enumerated');
});

test('resumed detail chronology is replaced only by the complete live list order, preserving captured fields', async () => {
  const job = createCollection({ tabId: 1, category: 'cuisine', limit: null });
  await collectNaverList(job, adapter().deps);
  const preserved = structuredClone(job.records);
  // An earlier unread card is missing from a checkpoint that already has later cards.
  job.records.splice(2, 1); job.status = 'failed'; job.enumerationComplete = false;
  const resumed = adapter(); await collectNaverList(job, resumed.deps);
  assert.equal(job.status, 'enumerated'); assert.deepEqual(resumed.clicked, ['card-2']);
  assert.deepEqual(job.records.map(row => row.cardKey), cards.map(row => row.key));
  assert.equal(job.orderEvidence.method, 'full-saved-list-traversal');
  for (const record of preserved.filter(row => row.cardKey !== 'card-2'))
    assert.deepEqual(job.records.find(row => row.cardKey === record.cardKey), record);
});

test('complete observed coverage reaches the real bottom and verifies it before finishing', async () => {
  const job = createCollection({ tabId: 1, limit: null }); const fake = adapter();
  let atEnd = false, endReads = 0, bottomMoves = 0;
  fake.deps.panel = async action => {
    if (action === 'bottom') { atEnd = true; bottomMoves++; }
    if (action === 'peek' && atEnd) endReads++;
    return { list, cards, scroll: { top: atEnd ? 600 : 0, height: 1000, viewport: 400, atEnd } };
  };
  await collectNaverList(job, fake.deps);
  assert.equal(job.status, 'enumerated'); assert.equal(job.records.length, 8);
  assert.equal(bottomMoves, 1); assert(endReads >= 3);
});

test('missing loading at the list end is an incomplete failure, never an empty list or deletion signal', async () => {
  const job = createCollection({ tabId: 1, limit: null }); await collectNaverList(job, adapter({ noLoading: true }).deps);
  assert.equal(job.status, 'failed'); assert.equal(job.records.length, 4); assert.match(job.error, /4\/8/);
  assert.equal(job.complete, false); assert.equal(job.enumerationComplete, false);
});

test('changed folder, count, sort or category stops before accepting another record', async () => {
  for (const changedList of [{ id: 'different' }, { expectedCount: 9 }, { sort: '이름순' }, { name: 'bar' }]) {
    const job = createCollection({ tabId: 1, category: 'cuisine', limit: null });
    await collectNaverList(job, adapter({ changeAfter: 2, changedList }).deps);
    assert.equal(job.status, 'failed'); assert.equal(job.records.length, 1); assert.equal(job.enumerationComplete, false);
  }
  const job = createCollection({ tabId: 1, category: 'bar' }); const fake = adapter();
  await collectNaverList(job, fake.deps); assert.equal(job.status, 'failed'); assert.equal(fake.clicked.length, 0);
});

test('duplicate real IDs and mismatched details are held without inventing identities', async () => {
  const duplicate = createCollection({ tabId: 1, limit: null }); await collectNaverList(duplicate, adapter({ duplicateId: true }).deps);
  assert.equal(duplicate.status, 'needs-review'); assert.equal(duplicate.records.length, 1);
  assert.equal(duplicate.pendingCards.length, 7); assert(duplicate.pendingCards.every(value => value.code === 'CARD_DUPLICATE_ID'));
  assert.equal(duplicate.enumerationComplete, false);
  const wrong = createCollection({ tabId: 1 }); await collectNaverList(wrong, adapter({ wrongName: true }).deps);
  assert.equal(wrong.status, 'needs-review'); assert.equal(wrong.records.length, 0); assert.equal(wrong.pendingCards.length, 8);
});

test('a permanently unreadable detail is retried automatically once while all other cards are saved', async () => {
  const job = createCollection({ tabId: 1, limit: null }); const fake = adapter({ holdAt: 'card-4' });
  await collectNaverList(job, fake.deps);
  assert.equal(job.status, 'needs-review'); assert.equal(job.records.length, 7); assert.equal(job.pendingCards.length, 1);
  assert.equal(job.pendingCards[0].cardKey, 'card-4'); assert.equal(job.pendingCards[0].attempts, 2);
  assert.equal(fake.clicked.filter(key => key === 'card-4').length, 2);
  assert.equal(fake.clicked.filter(key => key === 'card-7').length, 1);
  assert.equal(job.complete, false); assert.equal(job.enumerationComplete, false); assert.equal(job.scanReachedEnd, true);
  assert.equal(job.loadingAttempts, undefined);
  const restored = structuredClone(fake.saved.at(-1)); const next = adapter();
  await collectNaverList(restored, next.deps);
  assert.equal(restored.status, 'enumerated'); assert.equal(restored.records.length, 8);
  assert.deepEqual(next.clicked, ['card-4']); assert.equal(restored.pendingCards.length, 0);
});

test('a transient detail failure succeeds during the automatic retry pass without user input', async () => {
  const job = createCollection({ tabId: 1, limit: null }); const fake = adapter({ failOnceAt: 'card-2' });
  await collectNaverList(job, fake.deps);
  assert.equal(job.status, 'enumerated'); assert.equal(job.records.length, 8); assert.equal(job.pendingCards.length, 0);
  assert.equal(job.retryPasses, 1); assert.equal(fake.clicked.filter(key => key === 'card-2').length, 2);
  assert.equal(new Set(job.records.map(record => record.placeId)).size, 8);
});

test('a card changing immediately before its click is retried without losing the rest of the list', async () => {
  const job = createCollection({ tabId: 1, limit: null }); const fake = adapter(); const originalPanel = fake.deps.panel;
  let changed = false;
  fake.deps.panel = async (...args) => {
    if (args[0] === 'click' && args[2].key === 'card-3' && !changed) {
      changed = true; throw Object.assign(Error('선택 직전 카드 변경'), { code: 'CARD_SELECTION_CHANGED' });
    }
    return originalPanel(...args);
  };
  await collectNaverList(job, fake.deps);
  assert.equal(job.status, 'enumerated'); assert.equal(job.records.length, 8); assert.equal(job.retryPasses, 1);
  assert.equal(job.pendingCards.length, 0); assert.equal(fake.clicked.filter(key => key === 'card-3').length, 1);
});

test('180 saved records survive an unreadable next card while the following card is collected', async () => {
  const source = Array.from({ length: 182 }, (_, i) => ({ index: i, key: `saved-${i}`, name: `장소 ${i}`, listedAddress: '' }));
  const job = createCollection({ tabId: 1, limit: null }); job.list = { ...list, expectedCount: 182 };
  job.records = source.slice(0, 180).map(card => ({ cardKey: card.key, placeId: String(1000 + card.index),
    placeName: card.name, address: '이미 저장된 상세 주소', complete: false }));
  // Simulate a checkpoint written before the pending-card field existed.
  delete job.pendingCards; const preserved = structuredClone(job.records); const clicked = [];
  const panel = async (action, expected, card) => {
    if (action === 'click') clicked.push(card.index);
    return { list: job.list, cards: source.map(value => value.index === 180 ? { ...value, key: null,
      issueKey: 'diagnostic-180', issueCode: 'CARD_NAME_UNAVAILABLE', issue: '이름 표시 없음', name: '' } : value),
      scroll: { top: 1000, height: 1400, viewport: 400, atEnd: true } };
  };
  await collectNaverList(job, { panel, wait: async () => {}, persist: async () => {},
    detail: async card => ({ placeId: String(1000 + card.index), placeName: card.name, address: '상세에서 읽은 주소',
      nameEvidence: 'detail-dom', addressEvidence: 'detail-dom' }) });
  assert.equal(job.status, 'needs-review'); assert.equal(job.records.length, 181);
  assert.deepEqual(job.records.slice(0, 180), preserved); assert.deepEqual(clicked, [181]);
  assert.equal(job.pendingCards[0].code, 'CARD_NAME_UNAVAILABLE'); assert.equal(job.pendingCards[0].attempts, 0);
  assert.equal(job.records.at(-1).listedAddress, ''); assert.equal(job.enumerationComplete, false);
});

test('a permission failure after a card-local detail failure still stops instead of being skipped', async () => {
  const job = createCollection({ tabId: 1, limit: null }); const fake = adapter({ holdAt: 'card-1' });
  const originalPanel = fake.deps.panel;
  fake.deps.panel = async (...args) => {
    if (args[0] === 'peek' && fake.clicked.includes('card-1')) throw Error('주입 권한 상실');
    return originalPanel(...args);
  };
  await collectNaverList(job, fake.deps);
  assert.equal(job.status, 'failed'); assert.match(job.error, /권한/); assert.equal(job.records.length, 1);
  assert.equal(job.enumerationComplete, false);
});

test('checkpoint failure cannot report completed collection', async () => {
  const job = createCollection({ tabId: 1 }); const fake = adapter();
  fake.deps.persist = async () => { throw Error('저장 공간 부족'); };
  await assert.rejects(collectNaverList(job, fake.deps), /저장 공간 부족/);
  assert.equal(job.status, 'failed'); assert.equal(job.records.length, 0); assert.equal(fake.clicked.length, 0);
});

test('a nonmoving scroll container stops instead of looping forever', async () => {
  const job = createCollection({ tabId: 1, limit: null }); await collectNaverList(job, adapter({ noLoading: true, stuck: true }).deps);
  assert.equal(job.status, 'failed'); assert.match(job.error, /스크롤이 진행되지/); assert.equal(job.enumerationComplete, false);
});

test('delayed next-page loading survives more than three unchanged end probes', async () => {
  const job = createCollection({ tabId: 1, limit: null }); const fake = adapter({ noLoading: true, loadAfter: 6 });
  await collectNaverList(job, fake.deps);
  assert.equal(job.status, 'enumerated'); assert.equal(job.records.length, 8); assert(job.loadingAttempts >= 6);
  assert(fake.saved.some(value => value.phase === 'waiting-for-more' && value.records.length === 4));
  assert(job.loadingTrace.length <= 12); assert(job.lastPanel);
  assert.equal(new Set(fake.clicked).size, 8);
});

test('a completed load-more cycle is allowed to settle without a duplicate bottom request', async () => {
  const job = createCollection({ tabId: 1, limit: null });
  const fake = adapter({ noLoading: true, loadAfter: 2 });
  const panel = fake.deps.panel, actions = [];
  fake.deps.panel = async (...args) => { actions.push(args[0]); return panel(...args); };
  await collectNaverList(job, fake.deps);
  assert.equal(job.status, 'enumerated'); assert.equal(job.records.length, 8);
  assert(!actions.includes('bottom'));
  for (let index = 0; index < actions.length; index++)
    if (actions[index] === 'load-more') assert.equal(actions[index + 1], 'peek');
});

test('exhausted loading retries preserve checkpoints and bounded geometry diagnostics', async () => {
  const job = createCollection({ tabId: 1, limit: null }); const fake = adapter({ noLoading: true });
  await collectNaverList(job, fake.deps);
  assert.equal(job.status, 'failed'); assert.equal(job.records.length, 4); assert.equal(job.loadingAttempts, 20);
  assert.match(job.error, /추가 로딩을 20회/); assert.equal(fake.saved.at(-1).records.length, 4);
  assert.equal(job.loadingTrace.length, 12); assert.equal(job.lastPanel.loadedCards, 4);
  assert.equal(job.enumerationComplete, false);
});
