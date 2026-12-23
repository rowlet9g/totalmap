import { inspectNaverSavedList } from './naver-list.js';
import { inspectNaverDetailFields, buildNaverDetailSample, attachNaverDetailFields } from './detail.js';

export function naverBrowserAdapter(api, tabId, wait = null) {
  let currentListId;
  const tab = async () => {
    const value = await api.tabs.get(tabId);
    if (!value?.url || new URL(value.url).hostname !== 'map.naver.com')
      throw Error('원래 네이버 지도 탭이 닫히거나 다른 사이트로 바뀌었습니다. 목록 탭의 확장에서 이어하기를 실행하세요.');
    const folder = new URL(value.url).pathname.match(/^\/p\/favorite\/myPlace\/folder\/([a-f0-9]{32})(?:\/|$)/)?.[1];
    if (currentListId && folder && currentListId !== folder) throw Error('지도 탭에서 다른 저장 목록으로 이동했습니다.');
    return value;
  };
  wait ??= async milliseconds => {
    await tab();
    if (!api.runtime?.sendMessage) throw Error('확장 작업기의 대기 기능을 사용할 수 없습니다.');
    const result = await api.runtime.sendMessage({ type: 'totalmap-map-delay', tabId, milliseconds });
    if (result?.kind !== 'totalmap-delay-complete' || result.tabId !== tabId || result.milliseconds !== milliseconds)
      throw Error(result?.error || '확장 작업기의 대기 응답을 확인하지 못했습니다.');
    await tab();
  };
  let frameId, activatedForLoading = false, refreshedAtCardCount = null;
  const checkResult = results => {
    if (results.length !== 1 || !results[0].result) throw Error('목록 패널이 사라졌습니다.');
    if (results[0].result.issue) {
      const error = Error(results[0].result.issue);
      if (results[0].result.issueCode === 'CARD_SELECTION_CHANGED') error.code = 'CARD_SELECTION_CHANGED';
      throw error;
    }
    return results[0].result;
  };
  const panel = async (action, expected, card) => {
    const sourceTab = await tab();
    // A preceding peek already discovered this frame. The mutation injection
    // still rereads and validates the actual folder/count/sort/card before any
    // action; do not add a second identical full-list read just to rediscover it.
    // A lost frame or changed document fails rather than targeting another one.
    if (frameId !== undefined && expected && ['click', 'rewind'].includes(action)) {
      return checkResult(await api.scripting.executeScript({ target: { tabId, frameIds: [frameId] },
        func: inspectNaverSavedList, args: [{ action, expected, card }] }));
    }
    // Discover the one saved-list frame read-only before any navigation action.
    const probes = await api.scripting.executeScript({ target: { tabId, allFrames: true },
      func: inspectNaverSavedList, args: [{ action: 'peek', expected }] });
    const panels = probes.filter(result => result.result);
    if (panels.length !== 1) throw Error('저장 목록 패널 한 개를 찾지 못했습니다. 네이버 목록의 전체 탭을 열고 패널 연결을 확인하세요.');
    const observed = panels[0];
    if (observed.result.issue) throw Error(observed.result.issue);
    currentListId = observed.result.list.id;
    frameId = observed.frameId;
    if (action === 'peek') return observed.result;
    const loadingGrowth = async () => {
      await wait(1000); await tab();
      const current = checkResult(await api.scripting.executeScript({ target: { tabId, frameIds: [frameId] },
        func: inspectNaverSavedList, args: [{ action: 'peek', expected: expected ?? observed.result.list }] }));
      return current.cards.length > observed.result.cards.length ? current : null;
    };
    if (action === 'load-more') {
      // Reaching the end can already have started Naver's next-page request.
      // Observe its result before firing another visibility/scroll transition.
      const arrived = await loadingGrowth();
      if (arrived) return arrived;
    }
    const revealForLoading = action === 'load-more' && observed.result.scroll.visibility === 'hidden';
    if (['advance', 'load-more'].includes(action) &&
      (!activatedForLoading || (action === 'load-more' && sourceTab.active === false) || revealForLoading)) {
      // Let Naver deliver viewport-dependent loading on the actual map tab.
      // Activating a tab alone leaves an occluded window's document hidden.
      // Restore only the validated tab's owning window, only for more loading.
      let sourceWindow = null;
      if (revealForLoading) {
        if (!Number.isInteger(sourceTab.windowId) || !api.windows?.get || !api.windows?.update)
          throw Error('추가 로딩에 필요한 원래 지도 창의 표시를 복구할 수 없습니다.');
        sourceWindow = await api.windows.get(sourceTab.windowId);
        if ((await tab()).windowId !== sourceTab.windowId) throw Error('추가 로딩 직전 지도 탭의 창이 바뀌었습니다.');
      }
      await api.tabs.update(tabId, { active: true });
      if (sourceWindow) await api.windows.update(sourceTab.windowId,
        sourceWindow.state === 'minimized' ? { state: 'normal', focused: true } : { focused: true });
      activatedForLoading = true;
      await wait(250);
      await tab();
      if (sourceWindow && sourceWindow.state !== 'minimized' &&
        (refreshedAtCardCount === null || observed.result.cards.length > refreshedAtCardCount)) {
        const visibility = await api.scripting.executeScript({ target: { tabId, frameIds: [frameId] },
          func: inspectNaverSavedList, args: [{ action: 'peek', expected: expected ?? observed.result.list }] });
        if (visibility.length !== 1 || !visibility[0].result || visibility[0].result.issue)
          throw Error(visibility[0]?.result?.issue || '창 표시 확인 중 원래 목록 패널이 사라졌습니다.');
        if (visibility[0].result.scroll.visibility === 'hidden') {
          // A focused normal window can still be reported as occluded. Refresh
          // only this source window's rendering once per growing card count.
          // A stalled boundary cannot repeatedly minimize the same window.
          refreshedAtCardCount = observed.result.cards.length;
          if ((await tab()).windowId !== sourceTab.windowId) throw Error('창 표시 복구 직전 지도 탭의 창이 바뀌었습니다.');
          const restoreState = ['normal', 'maximized', 'fullscreen'].includes(sourceWindow.state) ? sourceWindow.state : 'normal';
          await api.windows.update(sourceTab.windowId, { state: 'minimized' });
          try { await wait(250); }
          finally { await api.windows.update(sourceTab.windowId, { state: restoreState, focused: true }); }
          if ((await tab()).windowId !== sourceTab.windowId) throw Error('창 표시 복구 중 지도 탭의 창이 바뀌었습니다.');
          await wait(500); await tab();
        }
      }
      if (action === 'load-more') {
        // Restoring visibility can itself load the next page. Do not re-enter
        // the boundary again after that successful, independently checked load.
        const arrived = await loadingGrowth();
        if (arrived) return arrived;
      }
    }
    let value = checkResult(await api.scripting.executeScript({ target: { tabId, frameIds: [frameId] },
      func: inspectNaverSavedList, args: [{ action, expected: expected ?? observed.result.list, card }] }));
    if (action === 'load-more') {
      // Keep the leave/re-enter cycle together, before checkpoint/report delay
      // or another window can occlude the source and suppress viewport loading.
      await wait(250); await tab();
      value = checkResult(await api.scripting.executeScript({ target: { tabId, frameIds: [frameId] },
        func: inspectNaverSavedList, args: [{ action: 'bottom', expected: expected ?? observed.result.list }] }));
    }
    return value;
  };
  const detail = async (card, previousId) => {
    let stable = null, problem = '상세 홈의 이름·주소가 로딩되지 않았습니다.';
    for (let attempt = 0; attempt < 20; attempt++) {
      await wait(500);
      const before = await tab();
      const results = await api.scripting.executeScript({ target: { tabId, allFrames: true }, func: inspectNaverDetailFields });
      const after = await tab();
      const route = value => { const url = new URL(value); return url.origin + url.pathname; };
      if (route(before.url) !== route(after.url)) { stable = null; continue; }
      try {
        const frames = results.map(value => value.result).filter(Boolean);
        const sample = attachNaverDetailFields(buildNaverDetailSample({ pageUrl: after.url,
          placeName: card.name, frameUrls: frames.map(value => value.sourceUrl) }), frames);
        if (previousId && sample.placeId === previousId) throw Error('이전 장소의 상세 화면이 아직 표시됩니다.');
        const fingerprint = JSON.stringify([sample.placeId, sample.placeName, sample.address]);
        if (fingerprint === stable) return sample;
        stable = fingerprint;
      } catch (error) { problem = error.message; stable = null; }
    }
    const error = Error(`장소 자동 읽기 실패 (${card.name}): ${problem}`);
    error.code = 'CARD_DETAIL_UNAVAILABLE';
    throw error;
  };
  return { panel, detail, wait };
}
