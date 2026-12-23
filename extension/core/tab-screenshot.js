// Diagnostic capture is limited to the already bound, active Naver map tab.
// A source change discards the image; never select another tab or request access.
export async function captureBoundMapTab(api, tabId) {
  const before = await api.tabs.get(tabId);
  if (!before?.active || !Number.isInteger(before.windowId) ||
    !['https://map.naver.com', 'http://map.naver.com'].includes(new URL(before.url).origin))
    throw Error('연결된 지도 탭이 활성 상태일 때만 화면 진단을 허용합니다.');
  const check = async () => {
    const current = await api.tabs.get(tabId);
    const active = await api.tabs.query({ windowId: before.windowId, active: true });
    if (!current.active || current.windowId !== before.windowId || current.url !== before.url ||
      active.length !== 1 || active[0].id !== tabId)
      throw Error('화면 진단 중 원래 지도 탭이 바뀌어 이미지를 보존하지 않습니다.');
  };
  await check();
  const dataUrl = await api.tabs.captureVisibleTab(before.windowId, { format: 'png' });
  await check();
  if (typeof dataUrl !== 'string' || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(dataUrl) || dataUrl.length > 8000000)
    throw Error('화면 진단 이미지 형식 또는 크기를 확인하지 못했습니다.');
  return { tabId, windowId: before.windowId, sourceUrl: before.url, dataUrl };
}
