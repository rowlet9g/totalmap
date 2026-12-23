import test from 'node:test';
import assert from 'node:assert/strict';
import { createKakaoCollection, collectKakaoList } from '../extension/core/kakao-collection.js';

function source() {
  let current = 1; const opened = [], visits = [];
  const cards = [
    [{ index: 0, name: '가 식당', address: '서울 예시로 1 (예시동)', placeId: null, url: null },
      { index: 1, name: '나 식당', address: '서울 예시로 2', placeId: null, url: null }],
    [{ index: 0, name: '다 식당', address: '서울 예시로 3', placeId: null, url: null }],
  ];
  const snapshot = () => ({ kind: 'kakao-saved-list-observation', provider: 'kakao', complete: false,
    list: { id: null, identityVerified: false, name: 'cuisine', expectedCount: 3, sort: '이름순', filter: '전체' },
    pagination: { currentPage: current, pageNumbers: [1, 2] }, cards: structuredClone(cards[current - 1]), guard: `page-${current}` });
  const adapter = {
    peek: async () => { visits.push(current); return snapshot(); },
    page: async (page, number) => { assert.equal(page.pagination.currentPage, current); current = number; },
    open: async (page, index) => { assert.equal(page.pagination.currentPage, current); opened.push([current, index]); },
    detail: async (page, index) => { const card = page.cards[index], placeId = String(current * 10 + index);
      return { kind: 'kakao-place-observation', list: page.list, pagination: page.pagination, selectedCard: card,
        detail: { placeId, url: `https://place.map.kakao.com/${placeId}`, name: card.name,
          address: card.address.replace(' (예시동)', ''), source: 'visible-kakao-place-infowindow' } }; },
  };
  return { adapter, cards, opened, visits };
}

test('every card is matched to its information window once; independent page reread verifies count and original order', async () => {
  const { adapter, opened, visits } = source(); const saved = [];
  const job = createKakaoCollection('sample', 'cuisine');
  await collectKakaoList(job, adapter, { save: async job => saved.push(structuredClone(job)) });
  assert.equal(job.status, 'verified'); assert.equal(job.enumerationComplete, true);
  assert.deepEqual(job.records.map(record => record.ordinal), [1, 2, 3]);
  assert.deepEqual(opened, [[1, 0], [1, 1], [2, 0]]);
  assert(visits.filter(page => page === 1).length >= 2); assert(visits.filter(page => page === 2).length >= 2);
  assert.equal(job.verification.orderMatchedCount, 3); assert.equal(job.verification.detailRereadPerformed, false);
  assert.equal(job.verification.listIdVerified, false); assert.equal(job.syncReady, false);
  assert(saved.some(value => value.records.length === 1));
});

test('a sampled checkpoint resumes without reopening already accepted places', async () => {
  const { adapter, opened } = source(); const job = createKakaoCollection('sample', 'cuisine');
  await collectKakaoList(job, adapter, { limit: 1 });
  assert.equal(job.status, 'sampled'); assert.equal(job.records.length, 1); assert.equal(job.enumerationComplete, false);
  await collectKakaoList(job, adapter);
  assert.equal(job.status, 'verified'); assert.deepEqual(opened, [[1, 0], [1, 1], [2, 0]]);
});

test('a field mismatch stops immediately, retains the prefix and never treats a similar street number as equal', async () => {
  const { adapter, opened } = source(); const real = adapter.detail;
  adapter.detail = async (page, index) => { const result = await real(page, index);
    if (index === 1) result.detail.address = '서울 예시로 20'; return result; };
  const job = createKakaoCollection('sample', 'cuisine');
  await assert.rejects(collectKakaoList(job, adapter), /주소가 다릅니다/);
  assert.equal(job.records.length, 1); assert.equal(job.status, 'failed'); assert.equal(job.enumerationComplete, false);
  assert.deepEqual(opened, [[1, 0], [1, 1]]);
});

test('duplicate IDs and missing info-window bindings stop rather than silently deduplicating', async () => {
  for (const failure of ['duplicate', 'wrong-card']) {
    const { adapter } = source(); const real = adapter.detail;
    adapter.detail = async (page, index) => { const result = await real(page, index);
      if (index === 1 && failure === 'duplicate') { result.detail.placeId = '10'; result.detail.url = 'https://place.map.kakao.com/10'; }
      if (index === 1 && failure === 'wrong-card') result.selectedCard = { ...result.selectedCard, index: 0 };
      return result; };
    const job = createKakaoCollection('sample', 'cuisine');
    await assert.rejects(collectKakaoList(job, adapter)); assert.equal(job.records.length, 1);
    assert.equal(job.status, 'failed'); assert.equal(job.verification, null);
  }
});

test('same-count reordering during final list verification is not a completed extraction', async () => {
  const { adapter, cards } = source(); const move = adapter.page; let visitedSecond = false;
  adapter.page = async (page, number) => {
    if (number === 2) visitedSecond = true;
    if (number === 1 && visitedSecond) cards[0] = cards[0].reverse().map((card, index) => ({ ...card, index }));
    await move(page, number);
  };
  const job = createKakaoCollection('sample', 'cuisine');
  await assert.rejects(collectKakaoList(job, adapter), /最終|최종/);
  assert.equal(job.records.length, 3); assert.equal(job.enumerationComplete, false); assert.equal(job.verification, null);
});

test('wrong sort, incomplete page ranges and changed resumed lists fail before opening another card', async () => {
  for (const change of [page => { page.list.sort = '등록순'; }, page => { page.pagination.pageNumbers = [2, 3]; }]) {
    const { adapter, opened } = source(); const peek = adapter.peek;
    adapter.peek = async () => { const page = await peek(); change(page); return page; };
    await assert.rejects(collectKakaoList(createKakaoCollection('sample', 'cuisine'), adapter)); assert.equal(opened.length, 0);
  }
  const { adapter, cards, opened } = source(); const job = createKakaoCollection('sample', 'cuisine');
  await collectKakaoList(job, adapter, { limit: 1 }); cards[0][1].address = '다른 주소';
  await assert.rejects(collectKakaoList(job, adapter), /이전 수집과/); assert.equal(opened.length, 1);
});
