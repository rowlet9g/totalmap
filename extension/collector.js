import { createCollection, collectNaverList } from './core/collection.js';
import { naverBrowserAdapter } from './core/collection-browser.js';
import { loadCollections, saveCollection } from './collection-storage.js';
import { download } from './storage.js';
const $ = selector => document.querySelector(selector);
const params = new URLSearchParams(location.search);
const labels = { running: '자동 수집 중', paused: '일시정지', sampled: '자동 표본 수집 완료',
  enumerated: '표시 개수까지 수집 완료 · 계정 및 전체 소속 검증은 남음',
  'needs-review': '목록 끝까지 순회 · 미확인 항목 남음', failed: '수집 중단 · 기록 보존' };
let job, running = false, pauseRequested = false, requestedTabId;
function render() {
  if (!job) return;
  $('#list-name').textContent = job.list ? `${job.list.name} · 폴더 ${job.list.id}` : '목록 확인 중';
  const pending = job.pendingCards ?? [];
  $('#progress').textContent = `${labels[job.status] ?? job.status} · ${job.records.length}/${job.list?.expectedCount ?? '?'}개` +
    (pending.length ? ` · 보류 기록 ${pending.length}건` : '');
  $('#meter').max = Math.max(1, job.list?.expectedCount ?? 1); $('#meter').value = job.records.length;
  $('#current').textContent = job.currentCard ? `${job.phase === 'retrying' ? '자동 재시도' : '현재 장소'}: ${job.currentCard.name}` :
    running && job.status === 'running' && job.phase === 'waiting-for-more' ? '자동 스크롤 후 다음 장소 묶음의 추가 로딩을 기다립니다…' :
    running && job.status === 'running' && job.phase === 'scrolling' ? '목록 자동 스크롤 중입니다. 다음 장소를 불러옵니다…' : '';
  $('#status').textContent = job.error || (job.status === 'needs-review' ?
    '다른 장소의 수집은 계속했고, 확인하지 못한 카드가 남았습니다. 보류 기록을 아래에서 확인하세요. 전체 수집 완료로 처리하지 않습니다.' :
    job.status === 'sampled' ? '자동으로 읽은 표본을 확인한 뒤 ‘이 목록 전체 수집’을 누르면 이어서 진행합니다.' :
    pending.length && running ? '읽지 못한 카드는 보류하고 다른 장소를 계속 수집합니다. 목록 끝에서 상세 읽기를 자동 재시도합니다.' : '');
  $('#pause').disabled = !running; $('#resume').disabled = running || ['enumerated', 'sampled'].includes(job.status);
  $('#all').disabled = running || job.status === 'enumerated'; $('#export').disabled = !job.records.length && !pending.length && !job.error;
  $('#pending-section').hidden = !pending.length;
  const pendingRoot = $('#pending'); pendingRoot.replaceChildren();
  for (const item of pending.slice(-20).reverse()) {
    const row = document.createElement('article'); row.className = 'capture';
    for (const [tag, text] of [['h3', item.name || '이름 미확인 카드'], ['p', item.reason],
      ['p', `관측 당시 카드 위치 ${item.observedIndex + 1} · 상세 읽기 실패 ${item.attempts}회`]]) {
      const node = document.createElement(tag); node.textContent = text; row.append(node);
    }
    pendingRoot.append(row);
  }
  const root = $('#records'); root.replaceChildren();
  // Render a bounded tail; all collected records remain in local storage and export.
  for (const record of job.records.slice(-20).reverse()) {
    const row = document.createElement('article'); row.className = 'capture';
    for (const [tag, text] of [['h3', `${record.placeName} · ID ${record.placeId}`], ['p', record.address], ['p', record.url]]) {
      const node = document.createElement(tag); node.textContent = text; row.append(node);
    }
    root.append(row);
  }
}
async function run(all = false) {
  if (running || !job) return;
  if (!navigator.locks) throw Error('중복 수집 방지 기능을 사용할 수 없습니다. 브라우저를 확인하세요.');
  await navigator.locks.request('totalmap-naver-collector', { ifAvailable: true }, async lock => {
    if (!lock) throw Error('다른 수집 화면에서 작업이 진행 중입니다. 그 화면에서 일시정지 후 실행하세요.');
    // Another collection screen may have advanced the checkpoint since this one opened.
    job = (await loadCollections()).find(value => value.id === job.id) ?? job;
    if (requestedTabId !== undefined) job.tabId = requestedTabId;
    running = true; pauseRequested = false;
    if (all) job.limit = null;
    render();
    try {
      const adapter = naverBrowserAdapter(chrome, job.tabId);
      await collectNaverList(job, { ...adapter, persist: saveCollection,
        shouldPause: () => pauseRequested, progress: render });
    } finally { running = false; render(); }
  });
}
const invoke = fn => () => fn().catch(error => { $('#status').textContent = error.message; });
$('#pause').addEventListener('click', () => { pauseRequested = true; $('#status').textContent = '현재 읽기를 마친 뒤 일시정지합니다…'; });
$('#resume').addEventListener('click', invoke(() => run()));
$('#all').addEventListener('click', invoke(() => run(true)));
$('#export').addEventListener('click', () => { if (job) download({ version: 1, kind: 'totalmap-collections', collections: [job] }, `totalmap-collection-${Date.now()}.json`); });
$('#dashboard').addEventListener('click', () => chrome.runtime.openOptionsPage());
try {
  if (!globalThis.chrome?.runtime?.id) throw Error('Whale의 Totalmap 확장에서 실행해야 합니다.');
  const existing = params.get('job');
  if (existing) {
    job = (await loadCollections()).find(value => value.id === existing);
    if (!job) throw Error('이어갈 수집 기록이 없습니다.');
    // Reopen without auto-running: a prior runner may still hold the lock.
    if (params.has('tab')) {
      const tabId = Number(params.get('tab')); if (!Number.isInteger(tabId) || tabId < 0) throw Error('지도 탭 ID가 잘못되었습니다.');
      job.tabId = tabId; requestedTabId = tabId;
    }
    render();
    $('#status').textContent = '지도 목록을 확인한 뒤 이어서 수집을 누르세요. 창을 닫기 직전 상태는 현재 실행 여부를 보장하지 않습니다.';
  } else {
    if (!params.has('tab')) throw Error('지도 목록 탭의 확장 버튼에서 수집을 시작하세요.');
    job = createCollection({ tabId: Number(params.get('tab')), category: params.get('category') || null,
      limit: params.get('limit') === 'all' ? null : 5 });
    // Bookmark this checkpoint so a reload reopens the job, not a second new job.
    history.replaceState(null, '', `collector.html?job=${encodeURIComponent(job.id)}`);
    await saveCollection(job); render(); await run();
  }
} catch (error) { $('#status').textContent = error.message; }
