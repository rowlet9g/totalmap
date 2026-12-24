import { inspectPage } from './capture.js';
import { parsePlaceLink, providerForPage } from './core/links.js';
import { load, save, download } from './storage.js';
import { LABELS } from './core/config.js';
import { buildNaverDetailSample, inspectNaverDetailUrl, attachNaverDetailFields, inspectNaverDetailFields } from './core/detail.js';
import { inspectNaverSavedList } from './core/naver-list.js';
import { loadCollections } from './collection-storage.js';
import { openCuisinePreview } from './core/preview-tab.js';
const status = document.querySelector('#status');
async function startKakaoSession(event, sync) {
  event.target.disabled = true;
  try {
    if (!await chrome.permissions.request({ origins: ['https://map.kakao.com/*', 'http://127.0.0.1/*'] }))
      throw Error('카카오맵과 로컬 작업기 연결 권한이 필요합니다.');
    const key = 'kakao-cuisine-trial';
    const previous = await chrome.storage.local.get([key, 'cuisine-sync-run']);
    const prior = previous[key];
    if (prior && !['ready', 'restored'].includes(prior.phase)) throw Error('이전 시험 상태부터 확인하세요. 새 저장은 차단됩니다.');
    if (previous['cuisine-sync-run']?.pending) throw Error('이전 저장 결과 확인이 필요합니다. 새 저장은 차단됩니다.');
    const tab = await chrome.tabs.create({ url: 'https://map.kakao.com/', active: false });
    const trial = { tabId: tab.id, phase: 'ready', run: crypto.randomUUID(), startedAt: Date.now() };
    await chrome.storage.local.set({ [sync ? 'cuisine-sync-run' : key]: trial,
      'totalmap-agent-connection': { enabled: true, tabId: tab.id, provider: 'kakao', [sync ? 'sync' : 'trial']: trial.run } });
    await chrome.tabs.create({ url: chrome.runtime.getURL('agent.html?tab=' + tab.id), active: true });
  } catch (error) { status.textContent = error.message; }
  finally { event.target.disabled = false; }
}
document.querySelector('#kakao-trial')?.addEventListener('click', e => startKakaoSession(e, false));
document.querySelector('#cuisine-sync')?.addEventListener('click', e => startKakaoSession(e, true));
document.querySelector('#cuisine-preview')?.addEventListener('click', async () => {
  try {
    if (!await chrome.permissions.request({ origins: ['https://map.kakao.com/*'] })) throw Error('카카오맵 접근 권한이 필요합니다.');
    await openCuisinePreview(chrome);
  } catch (error) { status.textContent = error.message; }
});
document.querySelector('#connect-agent').addEventListener('click', async event => {
  event.target.disabled = true;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const provider = providerForPage(tab?.url);
    if (!['naver', 'kakao'].includes(provider)) throw Error('네이버 또는 카카오 지도 탭에서 로컬 추출 연결을 시작하세요.');
    const origins = provider === 'kakao' ? ['https://map.kakao.com/*', 'http://127.0.0.1/*'] :
      ['https://map.naver.com/*', 'https://pages.map.naver.com/*', 'https://pcmap.place.naver.com/*', 'https://pt.map.naver.com/*', 'http://127.0.0.1/*'];
    if (!await chrome.permissions.request({ origins })) throw Error('선택한 지도와 이 PC의 연결 권한이 허용되지 않았습니다.');
    await chrome.storage.local.set({ 'totalmap-agent-connection': { enabled: true, tabId: tab.id, provider } });
    await chrome.tabs.create({ url: chrome.runtime.getURL(`agent.html?tab=${tab.id}`), active: true });
    status.textContent = '로컬 추출 연결 화면을 열었습니다. 연결 화면과 지도 탭을 유지하세요.';
  } catch (error) { status.textContent = `로컬 추출 연결 실패: ${error.message}`; }
  finally { event.target.disabled = false; }
});

async function openCollector(resume = false) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (providerForPage(tab?.url) !== 'naver') throw Error('네이버 저장 목록의 전체 탭에서 실행하세요.');
  if (!await chrome.permissions.contains({ origins: ['https://pages.map.naver.com/*', 'https://pcmap.place.naver.com/*'] }))
    throw Error('먼저 네이버 저장 패널 연결을 눌러 접근을 허용하세요.');
  const query = new URLSearchParams({ tab: String(tab.id), category: document.querySelector('#category').value,
    limit: document.querySelector('#collection-limit').value });
  if (resume) {
    const results = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true },
      func: inspectNaverSavedList, args: [{ action: 'peek' }] });
    const panels = results.map(value => value.result).filter(Boolean);
    if (panels.length !== 1 || panels[0].issue) throw Error(panels[0]?.issue || '저장 목록 한 개를 열고 실행하세요.');
    const jobs = await loadCollections();
    const job = jobs.findLast(value => value.list?.id === panels[0].list.id && value.status !== 'enumerated');
    if (!job) throw Error('이 목록의 이어갈 수집 기록이 없습니다. 새 수집을 시작하세요.');
    query.set('job', job.id);
  }
  await chrome.tabs.create({ url: chrome.runtime.getURL(`collector.html?${query}`) });
}
for (const [selector, resume] of [['#collect-list', false], ['#resume-list', true]]) {
  document.querySelector(selector).addEventListener('click', async event => {
    event.target.disabled = true;
    try { await openCollector(resume); }
    catch (error) { status.textContent = `자동 수집 시작 실패: ${error.message}`; }
    finally { event.target.disabled = false; }
  });
}

document.querySelector('#read-place').addEventListener('click', async event => {
  event.target.disabled = true;
  try {
    const [before] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (providerForPage(before?.url) !== 'naver') throw Error('네이버 장소 상세 홈 화면에서 실행하세요.');
    status.textContent = '선택한 장소의 이름·주소를 읽고 있습니다…';
    const results = await chrome.scripting.executeScript({
      target: { tabId: before.id, allFrames: true }, func: inspectNaverDetailFields });
    const [after] = await chrome.tabs.query({ active: true, currentWindow: true });
    // A popup-triggered read must stay on the same tab, route and title until it finishes.
    const route = url => { const value = new URL(url); return value.origin + value.pathname; };
    if (after?.id !== before.id || route(after.url) !== route(before.url) || after.title !== before.title)
      throw Error('읽는 동안 탭이나 장소가 바뀌었습니다. 화면 전환 완료 후 다시 실행하세요.');
    const frames = results.map(r => r.result).filter(Boolean);
    const sample = attachNaverDetailFields(buildNaverDetailSample({ pageUrl: after.url, pageTitle: after.title,
      placeName: document.querySelector('#detail-name').value, category: document.querySelector('#category').value || null,
      frameUrls: frames.map(f => f.sourceUrl) }), frames);
    sample.id = crypto.randomUUID(); sample.capturedAt = new Date().toISOString();
    const state = await load(); state.detailReads ??= []; state.detailReads.push(sample); await save(state);
    status.textContent = `${sample.placeName} · ID ${sample.placeId} · 주소를 이 확장에 기록했습니다. 관리 화면에서 확인할 수 있습니다. 전체 수집·동기화는 미검증입니다.`;
  } catch (error) { status.textContent = `이름·주소 읽기 실패: ${error.message}`; }
  finally { event.target.disabled = false; }
});

document.querySelector('#read-detail').addEventListener('click', async event => {
  event.target.disabled = true;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (providerForPage(tab?.url) !== 'naver') throw Error('네이버지도 탭에서 장소 카드 한 개를 연 뒤 실행하세요.');
    // The top URL can already identify the detail. Do not require extra frame access then.
    const topPlace = parsePlaceLink(tab.url);
    const results = topPlace?.provider === 'naver' ? [] : await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true }, func: inspectNaverDetailUrl });
    const sample = buildNaverDetailSample({ pageUrl: tab.url, pageTitle: tab.title,
      placeName: document.querySelector('#detail-name').value,
      frameUrls: results.map(r => r.result).filter(Boolean), category: document.querySelector('#category').value || null });
    sample.id = crypto.randomUUID(); sample.capturedAt = new Date().toISOString();
    const state = await load(); state.detailReads ??= []; state.detailReads.push(sample); await save(state);
    status.textContent = `네이버 장소 ID ${sample.placeId}를 이 확장에 기록했습니다. 관리 화면에서 확인할 수 있습니다. 목록 소속·전체 수집·동기화는 미검증입니다.`;
  } catch (error) { status.textContent = `상세 URL 읽기 실패: ${error.message}`; }
  finally { event.target.disabled = false; }
});
document.querySelector('#connect-naver').addEventListener('click', async () => {
  try {
    const granted = await chrome.permissions.request({ origins: ['https://pages.map.naver.com/*', 'https://pcmap.place.naver.com/*'] });
    status.textContent = granted ? '네이버 저장 패널 접근 허용 완료. 이제 화면 진단 실행을 눌러 주세요. 장소 저장·동기화는 실행되지 않습니다.'
      : '저장 패널 접근이 허용되지 않았습니다. 바깥 지도 화면만 읽을 수 있습니다.';
  } catch (error) { status.textContent = `연결 실패: ${error.message}`; }
});
document.querySelector('#dashboard').addEventListener('click', () => chrome.runtime.openOptionsPage());
document.querySelector('#capture').addEventListener('click', async event => {
  event.target.disabled = true;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const provider = providerForPage(tab?.url);
    if (!provider) throw new Error('네이버지도·카카오맵·Google 지도의 목록 탭에서 실행해 주세요.');
    status.textContent = '현재 페이지에 로딩된 링크를 읽고 있습니다…';
    const results = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: inspectPage });
    const frames = results.filter(r => r.result && !r.result.skipped).map(r => ({ ...r.result, frameId: r.frameId }));
    const candidates = new Map();
    for (const frame of frames) for (const link of frame.links) {
      const parsed = parsePlaceLink(link.href);
      if (parsed?.provider === provider) candidates.set(parsed.id || parsed.url, { ...parsed, label: link.label });
    }
    const state = await load();
    const capture = { version: 1, kind: 'page-probe', id: crypto.randomUUID(), provider,
      category: document.querySelector('#category').value || null,
      capturedAt: new Date().toISOString(), complete: false,
      source: 'visible-dom-links', candidates: [...candidates.values()],
      frames: frames.map(({ links, ...metadata }) => metadata),
      warning: '검색 결과나 추천 링크가 섞일 수 있습니다. 저장 목록 소속·국가·전체 조회는 미검증입니다.' };
    state.captures.push(capture);
    // Keep all captures; fail visibly on quota rather than silently discarding evidence.
    await save(state);
    const outcome = candidates.size ? `${LABELS[provider]}: 링크 후보 ${candidates.size}개. 전체 저장 개수는 아닙니다.`
      : `${LABELS[provider]}: 장소 읽기 미지원 — 현재 수집기가 이 화면의 장소를 식별하지 못했습니다. 실제 저장 장소가 0개라는 뜻이 아닙니다.`;
    status.textContent = outcome + ' 화면 구조 진단을 로컬에 기록했습니다.';
    try {
      const response = await fetch('http://127.0.0.1:47832/diagnostics', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(capture),
        signal: AbortSignal.timeout(4000)
      });
      if (!response.ok) throw Error('진단 수신 실패');
      status.textContent += ' 개발 폴더로 진단 전달 완료.';
    } catch {
      download({ version: 1, kind: 'totalmap-diagnostics', captures: [capture] }, `totalmap-diagnostics-${Date.now()}.json`);
      status.textContent += ' 자동 전달은 연결되지 않아 진단 JSON 다운로드를 시작했습니다. 다운로드가 차단되면 관리 화면의 내보내기를 사용할 수 있습니다.';
    }
  } catch (error) { status.textContent = `읽기 실패: ${error.message}`; }
  finally { event.target.disabled = false; }
});
