// Short delays belong to the extension worker, not a possibly hidden or
// replaced map document. No permanent keepalive, page injection or navigation.
export function handleMapDelay(message, sender, sendResponse, api,
  delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))) {
  if (message?.type !== 'totalmap-map-delay') return false;
  const run = async () => {
    if (!api.runtime?.id || sender?.id !== api.runtime.id)
      throw Error('이 확장 내부의 대기 요청만 허용합니다.');
    const { tabId, milliseconds } = message;
    if (!Number.isInteger(tabId) || tabId < 0 || !Number.isInteger(milliseconds) || milliseconds < 0 || milliseconds > 2000)
      throw Error('확장 대기 대상이나 시간이 잘못되었습니다.');
    const source = async () => {
      const tab = await api.tabs.get(tabId);
      const url = new URL(tab?.url);
      if (url.hostname !== 'map.naver.com' || !['http:', 'https:'].includes(url.protocol) || tab.discarded || tab.frozen)
        throw Error('대기 중 원래 지도 탭에 접근할 수 없습니다.');
    };
    await source();
    const start = performance.now();
    await delay(milliseconds);
    await source();
    return { kind: 'totalmap-delay-complete', tabId, milliseconds, elapsedMs: Math.round(performance.now() - start) };
  };
  const respond = response => { try { sendResponse(response); } catch { /* Requesting page was closed. */ } };
  void run().then(respond, error => respond({ kind: 'totalmap-delay-error', error: error.message }));
  // Keep the async message channel open; requested delays are limited to 0–2 s.
  return true;
}
