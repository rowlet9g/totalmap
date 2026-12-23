import { inspectKakaoSavedList } from './kakao-list.js';
import { inspectPage } from '../capture.js';
import { parsePlaceLink } from './links.js';

export function validateKakaoCommand(command) {
  if (!['kakao-list', 'kakao-diagnostics'].includes(command.action)) throw Error('허용되지 않은 카카오 명령입니다.');
  if (command.action === 'kakao-list') {
    if (!['peek', 'page', 'sort-open', 'sort-select', 'open-card', 'detail', 'separate-window', 'focus-window'].includes(command.operation)) throw Error('허용되지 않은 카카오 목록 탐색입니다.');
    if (command.operation !== 'peek' && (typeof command.guard !== 'string' || !command.guard.length || command.guard.length > 500000))
      throw Error('현재 카카오 목록의 확인 기록이 필요합니다.');
    if (command.operation === 'page' && (!Number.isInteger(command.page) || command.page < 1)) throw Error('페이지 번호가 필요합니다.');
    if (['open-card', 'detail'].includes(command.operation) && (!Number.isInteger(command.index) || command.index < 0)) throw Error('장소 순번이 필요합니다.');
  }
  return command;
}

export async function executeKakaoCommand(command, api, tabId) {
  validateKakaoCommand(command);
  const before = await api.tabs.get(tabId);
  const isMap = tab => {
    try { return ['http://map.kakao.com', 'https://map.kakao.com'].includes(new URL(tab.url).origin); }
    catch { return false; }
  };
  if (!isMap(before)) throw Error('연결된 카카오 지도 탭이 없거나 다른 사이트입니다.');
  if (before.discarded || before.frozen) throw Error('연결된 카카오 지도 탭이 정지됐습니다.');
  const read = async (func, request) => {
    const frames = await api.scripting.executeScript({ target: { tabId, frameIds: [0] }, func, args: [request] });
    if (frames.length !== 1 || frames[0].frameId !== 0 || !frames[0].result) throw Error('카카오 지도 본문 응답을 확인하지 못했습니다.');
    if (frames[0].result.kind === 'kakao-probe-error') throw Error(frames[0].result.error);
    return frames[0].result;
  };
  let result;
  if (command.action === 'kakao-list' && command.operation === 'focus-window') {
    const observed = await read(inspectKakaoSavedList, { action: 'peek' });
    if (observed.guard !== command.guard || !Number.isInteger(before.windowId) || !api.windows?.update)
      throw Error('확인한 카카오 목록 창만 앞으로 표시할 수 있습니다.');
    const checked = await api.tabs.get(tabId);
    if (checked.url !== before.url || checked.windowId !== before.windowId) throw Error('표시 전에 카카오 탭이 바뀌었습니다.');
    await api.tabs.update(tabId, { active: true });
    await api.windows.update(before.windowId, { focused: true, state: 'normal' });
    result = { ...observed, sourceWindowRevealed: true, windowId: before.windowId };
  } else if (command.action === 'kakao-list' && command.operation === 'separate-window') {
    const observed = await read(inspectKakaoSavedList, { action: 'peek' });
    if (observed.guard !== command.guard || !api.windows?.create) throw Error('확인한 카카오 목록 탭만 별도 창으로 분리할 수 있습니다.');
    const checked = await api.tabs.get(tabId);
    if (checked.url !== before.url || checked.windowId !== before.windowId) throw Error('분리 전에 원래 카카오 탭이 바뀌었습니다.');
    const created = await api.windows.create({ tabId, type: 'normal', focused: false, state: 'normal' });
    const moved = await api.tabs.get(tabId);
    if (!Number.isInteger(created?.id) || moved.windowId !== created.id || moved.url !== before.url)
      throw Error('분리된 창의 카카오 지도 탭을 확인하지 못했습니다.');
    result = { ...observed, windowSeparated: true, originalWindowId: before.windowId, windowId: created.id };
  } else if (command.action === 'kakao-list') {
    result = await read(inspectKakaoSavedList, { action: command.operation,
      guard: command.guard, index: command.index, page: command.page });
  } else {
    // Read only the bound map document. Private notes/reviews are not needed
    // to discover fields surrounding the names and addresses already observed.
    let observation = null, listError = null;
    try { observation = await read(inspectKakaoSavedList, { action: 'peek' }); }
    catch (error) { listError = error.message; }
    const textAllowlist = ['주소', '도로명', '지번', '상세보기', '장소명순', '이름순', '가나다순', '등록순',
      '최신순', '전체', 'cuisine', 'cafeteria', 'bar', '기본 그룹',
      ...(observation?.cards ?? []).flatMap(card => [card.name, card.address])];
    const structure = await read(inspectPage, { textAllowlist });
    if (structure.host !== 'map.kakao.com') throw Error('카카오 진단의 출처가 바뀌었습니다.');
    // The regular link probe is never persisted wholesale. Only recognized
    // canonical place URLs survive; no arbitrary href/query/handler is kept.
    const links = await read(inspectKakaoPlaceLinks, {});
    const candidates = [...new Map(links.urls.map(href => parsePlaceLink(href)).filter(place => place?.provider === 'kakao')
      .map(place => [place.id, place])).values()];
    const window = api.windows?.get && Number.isInteger(before.windowId) ? await api.windows.get(before.windowId) : null;
    // Only metadata for the bound source and tabs it directly opened, within
    // its own work window. Never inspect unrelated browsing pages or titles.
    const related = api.tabs?.query && Number.isInteger(before.windowId) ?
      (await api.tabs.query({ windowId: before.windowId })).filter(tab => tab.openerTabId === tabId).map(tab => {
        let place = null;
        try { const parsed = parsePlaceLink(tab.url); if (parsed?.provider === 'kakao') place = parsed; } catch {}
        return { id: tab.id, active: tab.active, discarded: tab.discarded ?? false, place };
      }) : [];
    result = { kind: 'kakao-field-diagnostic', complete: false, observation, listError, structure, candidates, infoWindows: links.infoWindows,
      sourceTab: { active: before.active, windowId: before.windowId, discarded: before.discarded ?? false },
      sourceWindow: window ? { state: window.state, focused: window.focused } : null, openedTabs: related };
  }
  const after = await api.tabs.get(tabId);
  if (!isMap(after) || before.url !== after.url) throw Error('작업 중 카카오 지도 탭의 주소가 바뀌었습니다. 새 화면을 진단해야 합니다.');
  return result;
}

// No raw link labels, query parameters, scripts, data attributes or app state.
function inspectKakaoPlaceLinks() {
  if (location.hostname !== 'map.kakao.com') return null;
  const urls = new Set();
  for (const node of Array.from(document.querySelectorAll('a[href]')).slice(0, 5000)) {
    if (!node.getClientRects().length) continue;
    try {
      const url = new URL(node.href, location.href);
      if (!['http:', 'https:'].includes(url.protocol)) continue;
      const direct = url.hostname === 'place.map.kakao.com' && url.pathname.match(/^\/([1-9]\d*)\/?$/);
      const id = direct?.[1] || (url.hostname === 'map.kakao.com' ? url.searchParams.get('itemId') : null);
      if (id && /^[1-9]\d*$/.test(id)) urls.add(`https://place.map.kakao.com/${id}`);
    } catch { /* Non-place links are not evidence. */ }
  }
  const visible = root => Array.from(root).filter(node => node.getClientRects().length);
  const values = (root, selector) => visible(root.querySelectorAll(selector))
    .map(node => (node.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 200));
  const infoWindows = visible(document.querySelectorAll('.PlaceInfoWindow')).map(popup => ({
    names: values(popup, '.head_tooltip .placename a.name'),
    addresses: values(popup, '.content_place p.address'),
    detailLinks: visible(popup.querySelectorAll('a')).map(node => {
      let canonicalUrl = null, host = null, path = null, queryKeys = [];
      try {
        const url = new URL(node.href, location.href), match = url.pathname.match(/^\/([1-9]\d*)\/?$/);
        if (['http:', 'https:'].includes(url.protocol) && ['map.kakao.com', 'place.map.kakao.com'].includes(url.hostname)) {
          host = url.hostname; path = url.pathname; queryKeys = [...url.searchParams.keys()];
          const id = url.hostname === 'place.map.kakao.com' ? match?.[1] : url.searchParams.get('itemId');
          if (id && /^[1-9]\d*$/.test(id)) canonicalUrl = `https://place.map.kakao.com/${id}`;
        }
      } catch { /* No arbitrary script or link payload is retained. */ }
      return { cls: String(node.getAttribute('class') || ''),
        parentClass: String(node.parentElement?.getAttribute('class') || ''), canonicalUrl, host, path, queryKeys };
    }),
  }));
  return { urls: [...urls], infoWindows };
}
