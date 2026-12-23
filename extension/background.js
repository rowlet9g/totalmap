import { handleMapDelay } from './core/worker-delay.js';
import { openCuisinePreview } from './core/preview-tab.js';

// Resume only a connection explicitly enabled by the user. No general browser
// discovery, external messaging, account writes or arbitrary code execution.
export async function restoreAgent(api) {
  const config = (await api.storage.local.get('totalmap-agent-connection'))['totalmap-agent-connection'];
  if (!config?.enabled || !Number.isInteger(config.tabId)) return;
  try {
    const tab = await api.tabs.get(config.tabId);
    const provider = config.provider ?? 'naver';
    if (!['naver', 'kakao'].includes(provider)) return;
    const host = provider === 'kakao' ? 'map.kakao.com' : 'map.naver.com';
    if (!tab?.url || new URL(tab.url).hostname !== host) return;
    const base = api.runtime.getURL('agent.html');
    const previous = (await api.tabs.query({})).filter(value => {
      if (!value.url || !(value.url === base || value.url.startsWith(base + '?') || value.url.startsWith(base + '#'))) return false;
      return new URL(value.url).searchParams.get('tab') === String(config.tabId);
    });
    if (previous.length) await api.tabs.remove(previous.map(value => value.id));
    const transitAccess = provider === 'kakao' || await api.permissions.contains({ origins: ['https://pt.map.naver.com/*'] });
    await api.tabs.create({ url: api.runtime.getURL(`agent.html?tab=${config.tabId}`),
      windowId: tab.windowId, active: !transitAccess || previous.some(value => value.active) });
  } catch { /* Closed source tabs require an explicit reconnect, never guessed tab IDs. */ }
}
export async function startCuisinePreview(api) {
  const key = 'cuisine-preview-on-start';
  if ((await api.storage.local.get(key))[key] !== true ||
      !await api.permissions.contains({ origins: ['https://map.kakao.com/*'] })) return;
  await openCuisinePreview(api, false);
}

if (globalThis.chrome) {
  chrome.runtime.onStartup?.addListener(() => void startCuisinePreview(chrome));
  chrome.runtime.onInstalled.addListener(details => { if (details.reason === 'update') void restoreAgent(chrome); });
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => handleMapDelay(message, sender, sendResponse, chrome));
}
