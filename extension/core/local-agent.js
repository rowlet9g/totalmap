import { LIST_NAMES } from './config.js';
import { inspectNaverNavigation } from './naver-navigation.js';
import { naverBrowserAdapter } from './collection-browser.js';
import { createCollection, collectNaverList } from './collection.js';
import { loadCollections, saveCollection } from '../collection-storage.js';
import { buildVerifiedExport, diagnoseCollectionDifferences } from './export.js';
import { inspectNaverDetailUrl, inspectNaverDetailFields } from './detail.js';
import { inspectPage } from '../capture.js';
import { captureBoundMapTab } from './tab-screenshot.js';
import { validateKakaoCommand, executeKakaoCommand } from './kakao-agent.js';
import { validateTrial, runTrial } from './kakao-trial.js';
import { validateCuisineSync, runCuisineSync } from './cuisine-sync.js';

export const AGENT_URL = 'http://127.0.0.1:47833';
export const AGENT_ACTIONS = ['status', 'diagnostics', 'navigation', 'panel', 'collect', 'verify', 'export', 'reload', 'kakao-list', 'kakao-diagnostics', 'kakao-trial', 'cuisine-sync'];
export function validateAgentCommand(command) {
  if (!command || !/^[a-zA-Z0-9_-]{1,80}$/.test(command.id || '') || !AGENT_ACTIONS.includes(command.action)) throw Error('허용되지 않은 로컬 명령입니다.');
  if (command.action === 'kakao-trial') validateTrial(command);
  else if (command.action === 'cuisine-sync') validateCuisineSync(command);
  else if (command.action.startsWith('kakao-')) validateKakaoCommand(command);
  if (command.action === 'navigation' && !['peek', 'sort-open', 'sort-select', 'sort-latest', 'all-lists', 'select-folder', 'dismiss-unavailable', 'separate-window'].includes(command.operation)) throw Error('허용되지 않은 목록 탐색입니다.');
  if (command.action === 'navigation' && command.operation === 'select-folder' && !Object.values(LIST_NAMES.naver).includes(command.name)) throw Error('허용되지 않은 목록입니다.');
  if (command.action === 'panel' && !['peek', 'rewind', 'advance', 'load-more', 'bottom'].includes(command.operation)) throw Error('허용되지 않은 목록 조회입니다.');
  if (command.action === 'collect' && !Object.hasOwn(LIST_NAMES.naver, command.category)) throw Error('허용되지 않은 분류입니다.');
  if (['verify', 'export'].includes(command.action) && typeof command.jobId !== 'string') throw Error('수집 작업 ID가 필요합니다.');
  if (command.action === 'diagnostics' && command.jobId !== undefined && typeof command.jobId !== 'string') throw Error('진단 작업 ID가 잘못되었습니다.');
  if (command.action === 'diagnostics' && command.structure !== undefined && typeof command.structure !== 'boolean') throw Error('진단 구조 선택이 잘못되었습니다.');
  if (command.screenshot !== undefined && (command.action !== 'diagnostics' || typeof command.screenshot !== 'boolean' ||
    command.structure !== true || typeof command.jobId !== 'string')) throw Error('화면 진단에는 실패 작업 ID와 구조 진단이 필요합니다.');
  if (command.delayMilliseconds !== undefined && (command.action !== 'diagnostics' ||
    !Number.isInteger(command.delayMilliseconds) || command.delayMilliseconds < 0 || command.delayMilliseconds > 2000))
    throw Error('대기 진단은 0~2000ms 범위에서만 허용합니다.');
  if (command.compareJobId !== undefined && (command.action !== 'diagnostics' || typeof command.jobId !== 'string' || typeof command.compareJobId !== 'string'))
    throw Error('저장 기록 대조 진단에는 두 작업 ID가 필요합니다.');
  if (command.action === 'reload' && command.scope !== undefined && command.scope !== 'map') throw Error('허용되지 않은 재시작 대상입니다.');
  if (command.reveal !== undefined && (command.action !== 'reload' || command.scope !== 'map' || typeof command.reveal !== 'boolean'))
    throw Error('지도 창 복구는 지정된 지도 새로고침에서만 허용합니다.');
  return command;
}

// Only command polling can retry. A received/in-flight command is never replayed.
export async function waitForAgentCommand({ request, wait, onWaiting = () => {}, shouldStop = () => false }) {
  while (!shouldStop()) {
    try { return await request(); }
    catch (error) {
      if (!(error.status === 400 || error.status >= 500 || ['TypeError', 'TimeoutError', 'AbortError'].includes(error.name))) throw error;
      await onWaiting(error); await wait(2000);
    }
  }
  return { command: null };
}

// Bootstrap can run before the local server is started after a PC restart.
// Retry only that handshake, checking the originally bound source every time.
export async function connectAgentSession(api, tabId, { request, wait, provider = 'naver',
  onWaiting = () => {}, shouldStop = () => false }) {
  if (!Number.isInteger(tabId) || tabId < 0 || !api?.tabs?.get || !api?.runtime?.getManifest ||
    typeof request !== 'function' || typeof wait !== 'function') throw Error('로컬 연결 설정이 올바르지 않습니다.');
  if (!['naver', 'kakao'].includes(provider)) throw Error('지원하지 않는 지도 연결입니다.');
  const sourceHost = provider === 'kakao' ? 'map.kakao.com' : 'map.naver.com';
  let initialLoads = 0;
  const attached = await waitForAgentCommand({ wait, onWaiting, shouldStop, request: async () => {
    let tab;
    try { tab = await api.tabs.get(tabId); }
    catch (error) { throw Error('연결할 지도 탭을 찾지 못했습니다. 지도 탭의 팝업에서 다시 연결하세요.', { cause: error }); }
    // A newly created background tab can have only a pending URL at first.
    // Wait for its committed origin before attaching, never trust pendingUrl alone.
    if (provider === 'kakao' && (!tab?.url || tab.url === 'about:blank') &&
        (tab?.status === 'loading' || tab?.pendingUrl === 'https://map.kakao.com/') &&
        (!tab.pendingUrl || tab.pendingUrl === 'https://map.kakao.com/') && initialLoads++ < 8)
      throw new DOMException('카카오맵 탭을 여는 중입니다.', 'TimeoutError');
    let origin = null;
    try { origin = new URL(tab?.url).origin; } catch { /* A malformed source is not a transport retry. */ }
    if (![`https://${sourceHost}`, `http://${sourceHost}`].includes(origin))
      throw Error('연결할 지도 탭이 없거나 다른 사이트로 바뀌었습니다.');
    return request({ tabId, version: api.runtime.getManifest().version, provider });
  } });
  if (shouldStop()) return null;
  if (!/^[a-f0-9]{64}$/.test(attached?.session ?? '')) throw Error('로컬 서버의 연결 응답을 확인하지 못했습니다.');
  return attached;
}

export async function executeAgentCommand(command, api, tabId, report = async () => {}, shouldPause = () => false) {
  validateAgentCommand(command);
  if (command.action === 'reload' && command.scope !== 'map') return { reload: true };
  if (command.action === 'kakao-trial') return runTrial(command, api, tabId, shouldPause);
  if (command.action === 'cuisine-sync') return runCuisineSync(command, api, tabId, report, shouldPause);
  if (command.action.startsWith('kakao-')) return executeKakaoCommand(command, api, tabId);
  const tab = await api.tabs.get(tabId);
  if (!tab?.url || new URL(tab.url).hostname !== 'map.naver.com') throw Error('연결된 네이버 지도 탭이 없거나 다른 사이트입니다.');
  if (tab.discarded || tab.frozen) throw Error('지도 탭이 메모리에서 제거되었거나 정지됐습니다. 지도 탭을 복구한 뒤 재개해야 합니다.');
  if (command.action === 'reload' && command.scope === 'map') {
    // Only refresh the already bound Naver tab; no URL input or account write.
    if (command.reveal === true) {
      if (!Number.isInteger(tab.windowId) || !api.windows?.get || !api.windows?.update)
        throw Error('연결된 지도 창의 표시 상태를 복구할 수 없습니다.');
      const window = await api.windows.get(tab.windowId);
      await api.tabs.update(tabId, { active: true });
      await api.windows.update(tab.windowId, window.state === 'minimized' ? { state: 'normal', focused: true } : { focused: true });
    }
    await api.tabs.reload(tabId);
    return { mapReload: true, mapWindowRevealed: command.reveal === true, tabId,
      sourceOrigin: new URL(tab.url).origin, path: new URL(tab.url).pathname };
  }
  const adapter = naverBrowserAdapter(api, tabId);
  if (command.action === 'navigation' && command.operation === 'separate-window') {
    const observed = await adapter.panel('peek');
    if (!Object.values(LIST_NAMES.naver).includes(observed.list.name) || !api.windows?.create)
      throw Error('확인한 대상 저장 목록을 별도 창으로 옮길 수 없습니다.');
    const before = await api.tabs.get(tabId);
    if (before.windowId !== tab.windowId || before.url !== tab.url)
      throw Error('작업 창을 만들기 전에 원래 지도 탭이 바뀌었습니다.');
    // Move only the already bound tab. No new URL, profile or service mutation.
    const created = await api.windows.create({ tabId, type: 'normal', focused: true });
    const after = await api.tabs.get(tabId);
    if (!Number.isInteger(created?.id) || after.windowId !== created.id || after.url !== before.url)
      throw Error('분리된 작업 창에서 원래 지도 탭을 확인하지 못했습니다.');
    return { mapWindowSeparated: true, tabId, originalWindowId: before.windowId,
      originalIndex: before.index, windowId: created.id, list: observed.list };
  }
  if (command.action === 'status') {
    const locks = navigator.locks?.query ? await navigator.locks.query() : null;
    const window = api.windows?.get && Number.isInteger(tab.windowId) ? await api.windows.get(tab.windowId) : null;
    return { tabId, active: tab.active, discarded: tab.discarded ?? false,
      frozen: tab.frozen ?? false, origin: new URL(tab.url).origin, path: new URL(tab.url).pathname,
      window: window ? { id: window.id, state: window.state, focused: window.focused } : null,
      transitAccess: await api.permissions.contains({ origins: ['https://pt.map.naver.com/*'] }),
      mapAccess: await api.permissions.contains({ origins: ['https://map.naver.com/*'] }),
      savedPanelAccess: await api.permissions.contains({ origins: ['https://pages.map.naver.com/*'] }),
      placeAccess: await api.permissions.contains({ origins: ['https://pcmap.place.naver.com/*'] }),
      collectorRunning: locks ? locks.held.some(lock => lock.name === 'totalmap-naver-collector') : null,
      collections: (await loadCollections()).map(job => ({ id: job.id, category: job.category, list: job.list,
        count: job.records.length, status: job.status, error: job.error, verificationJobId: job.verificationJobId,
        orderEvidence: job.orderEvidence ?? null })) };
  }
  if (command.action === 'diagnostics') {
    // An inaccessible child frame must not hide the source tab's iframe paths
    // or the persisted failure. This is diagnosis only, never capture success.
    const probeErrors = [];
    const collections = command.jobId ? await loadCollections() : [];
    const job = command.jobId ? collections.find(value => value.id === command.jobId) : null;
    let comparison = null;
    if (command.compareJobId !== undefined) {
      const reread = collections.find(value => value.id === command.compareJobId);
      comparison = diagnoseCollectionDifferences(job, reread);
      if ((await adapter.panel('peek')).list.id !== job.list.id) throw Error('대조 진단 대상 목록이 현재 지도와 다릅니다.');
    }
    const probe = async func => {
      try { return await api.scripting.executeScript({ target: { tabId, allFrames: true }, func }); }
      catch (error) { probeErrors.push({ probe: func.name, error: error.message }); return []; }
    };
    const urls = await probe(inspectNaverDetailUrl);
    const fields = await probe(inspectNaverDetailFields);
    const catalogs = command.structure ? await probe(inspectNaverNavigation) : [];
    const structureFrameIds = [...new Set([0, ...catalogs.filter(frame =>
      frame.result?.sourceUrl === 'https://pages.map.naver.com/save-pages/pc/all-list' ||
      (job?.status === 'failed' && frame.result?.sourceUrl === job.list?.sourceUrl)).map(frame => frame.frameId),
      ...urls.filter(frame => frame.frameId !== 0 &&
      (frame.result?.startsWith('https://pt.map.naver.com/') ||
        frame.result?.startsWith('https://pcmap.place.naver.com/') ||
        frame.result?.startsWith('https://pages.map.naver.com/airport/ends/pc/home/'))).map(frame => frame.frameId)])];
    let structureResults = [];
    if (command.structure) {
      try { structureResults = await api.scripting.executeScript({ target: { tabId, frameIds: structureFrameIds },
        func: inspectPage, args: [{ omitSavedCardContent: true,
          textAllowlist: ['주소', ...(job?.pendingCards ?? []).map(card => card.name).filter(Boolean)] }] }); }
      catch (error) { probeErrors.push({ probe: 'inspectPage', error: error.message }); }
    }
    const structure = command.structure ? structureResults
      .map(frame => ({ frameId: frame.frameId, host: frame.result?.host, documentVisibility: frame.result?.documentVisibility,
        structure: frame.result?.structure,
        structureTruncated: frame.result?.structureTruncated, frameSources: frame.result?.frameSources })) : null;
    let delayProbe = null;
    if (command.delayMilliseconds !== undefined) {
      const start = performance.now();
      try {
        await adapter.wait(command.delayMilliseconds);
        delayProbe = { requestedMilliseconds: command.delayMilliseconds,
          elapsedMilliseconds: Math.round(performance.now() - start), completed: true };
      } catch (error) { delayProbe = { requestedMilliseconds: command.delayMilliseconds, completed: false, error: error.message }; }
    }
    let screenshot = null;
    if (command.screenshot === true) {
      try {
        if (job?.status !== 'failed' || !probeErrors.some(value => value.probe === 'inspectPage'))
          throw Error('문서 진단이 실패한 중단 작업에서만 화면 진단을 허용합니다.');
        screenshot = { completed: true, ...(await captureBoundMapTab(api, tabId)) };
      } catch (error) { screenshot = { completed: false, error: error.message }; }
    }
    return { frames: urls.filter(frame => frame.result).map(frame => ({ frameId: frame.frameId, sourceUrl: frame.result,
      fields: fields.find(value => value.frameId === frame.frameId)?.result ?? null })),
      sourceOrigin: new URL(tab.url).origin, probeErrors, structure, comparison, delayProbe, screenshot, job: job && { id: job.id, status: job.status, count: job.records.length,
        orderEvidence: job.orderEvidence ?? null, failure: job.failure,
        pendingCards: job.pendingCards, lastPanel: job.lastPanel } };
  }
  if (command.action === 'navigation') {
    const probes = await api.scripting.executeScript({ target: { tabId, allFrames: true }, func: inspectNaverNavigation,
      args: [{ action: 'peek' }] });
    const frames = probes.filter(value => value.result);
    if (frames.length !== 1) throw Error('저장 목록 탐색 프레임 한 개를 찾지 못했습니다.');
    if (command.operation === 'peek') return frames[0].result;
    const results = await api.scripting.executeScript({ target: { tabId, frameIds: [frames[0].frameId] },
      func: inspectNaverNavigation, args: [{ action: command.operation, name: command.name }] });
    if (results.length !== 1 || !results[0].result || results[0].result.issue) throw Error(results[0]?.result?.issue || '목록 탐색 결과가 없습니다.');
    await adapter.wait(1000); return results[0].result;
  }
  if (command.action === 'panel') return adapter.panel(command.operation);
  const jobs = await loadCollections();
  if (command.action === 'export') {
    const original = jobs.find(job => job.id === command.jobId), reread = jobs.find(job => job.id === original?.verificationJobId);
    return buildVerifiedExport(original, reread);
  }
  let original = null;
  if (command.action === 'verify') {
    original = jobs.find(job => job.id === command.jobId);
    if (!original || original.status !== 'enumerated') throw Error('전체 수집을 마친 작업의 재조회만 시작할 수 있습니다.');
    if ((await adapter.panel('peek')).list.id !== original.list.id) throw Error('재조회 대상 목록이 현재 지도와 다릅니다.');
  }
  let job = command.resumeJobId ? jobs.find(value => value.id === command.resumeJobId) : null;
  const category = original?.category ?? command.category;
  if (command.resumeJobId && (!job || job.category !== category)) throw Error('재개할 분류와 작업이 다릅니다.');
  if (job && job.list?.sort !== '장소명순') throw Error('기존 최신순 작업은 보존합니다. 장소명순 새 작업으로 시작해야 합니다.');
  job ??= createCollection({ tabId, category, limit: null, errorPolicy: 'stop', requiredSort: '장소명순' });
  job.tabId = tabId; job.limit = null; job.errorPolicy = 'stop'; job.requiredSort = '장소명순';
  await navigator.locks.request('totalmap-naver-collector', { ifAvailable: true }, async lock => {
    if (!lock) throw Error('다른 수집기가 실행 중입니다. 병행 실행하지 않습니다.');
    await collectNaverList(job, { ...adapter, shouldPause, persist: async checkpoint => { await saveCollection(checkpoint);
      await report({ type: 'progress', jobId: checkpoint.id, status: checkpoint.status, list: checkpoint.list,
        count: checkpoint.records.length, error: checkpoint.error, currentCard: checkpoint.currentCard, lastPanel: checkpoint.lastPanel }); } });
  });
  if (job.status !== 'enumerated') throw Object.assign(Error(job.error || '전체 개수를 확보하지 못해 추출을 중단했습니다.'), { jobId: job.id });
  if (original) { buildVerifiedExport(original, job); original.verificationJobId = job.id; await saveCollection(original); }
  return { jobId: job.id, count: job.records.length, list: job.list, status: job.status,
    orderEvidence: job.orderEvidence ?? null, originalJobId: original?.id ?? null };
}
