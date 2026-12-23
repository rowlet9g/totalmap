import { executeKakaoCommand } from './kakao-agent.js';
import { compareCuisine } from './cuisine-pilot.js';

// Runs only in the dedicated map tab. No arbitrary selector, URL or label input.
export function openCuisinePanel(alreadyClicked) {
  if (location.origin !== 'https://map.kakao.com') return 'wrong-map';
  const visible = selector => [...document.querySelectorAll(selector)].filter(el => el.getClientRects().length);
  const label = el => el.textContent.trim();
  const directory = '.FavoriteListView .favorite_directory';
  const headers = visible(directory + ' .FavoriteDetailSummary h4.tit_summary');
  if (headers.length) return headers.length === 1 && label(headers[0]) === 'cuisine' ? 'ready' : 'wrong-list';
  if (!alreadyClicked.includes('my')) {
    const my = visible('li.favorite.favorite-INACTIVE a.mainmenutab').filter(el => label(el) === 'MY');
    if (my.length === 1) { my[0].click(); return 'my'; }
  }
  if (alreadyClicked.includes('folder') || visible(directory + ' .FavoriteDetailItem').length) return 'waiting';
  const links = visible(directory + ' a').filter(el => {
    const href = el.getAttribute('href');
    return (!href || href === '#' || href === 'javascript:void(0)') &&
      (label(el) === 'cuisine' || [...el.querySelectorAll('span')].some(span => label(span) === 'cuisine'));
  });
  if (links.length > 1) return 'ambiguous';
  if (!links.length) return 'waiting';
  links[0].click();
  return 'folder';
}

// Only follow the extension's own new tab. Never take over a user's map tab.
export async function readCuisineSample(api, tabId, sources, progress = () => {},
  delay = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  const command = (operation, page, index) => executeKakaoCommand({
    action: 'kakao-list', operation, guard: page?.guard, index,
  }, api, tabId);
  const clicked = [];
  let page;
  for (let attempt = 0; attempt < 30; attempt++) {
    const tab = await api.tabs.get(tabId);
    if (tab.status === 'complete') {
      if (!tab.url || new URL(tab.url).origin !== 'https://map.kakao.com') throw Error('전용 탭이 카카오맵을 벗어났습니다.');
      const [frame] = await api.scripting.executeScript({ target: { tabId, frameIds: [0] },
        func: openCuisinePanel, args: [[...clicked]] });
      const step = frame?.result;
      if (['wrong-map', 'wrong-list', 'ambiguous'].includes(step)) throw Error('카카오 cuisine 목록 하나를 지정할 수 없습니다.');
      if (step === 'my' || step === 'folder') clicked.push(step);
      if (step === 'ready') {
        try { page = await command('peek'); break; }
        catch (error) { if (attempt >= 29) throw error; }
      }
    }
    await delay(500);
  }
  if (page?.list?.name !== 'cuisine' || page.list.filter !== '전체')
    throw Error('카카오 MY에서 cuisine을 찾지 못했습니다. 전용 탭의 로그인과 목록을 확인하세요.');
  progress('현재 페이지에서 일치하는 장소의 ID만 확인하는 중');
  const cards = structuredClone(page.cards);
  const initial = compareCuisine(sources, cards);
  for (const row of initial.rows.filter(row => row.status === 'check-id')) {
    const [candidate] = row.candidates;
    const card = cards.find(c => c.name === candidate.name && c.address === candidate.address);
    await command('open-card', page, card.index);
    // A missing popup keeps this row pending, without invalidating earlier matches.
    for (let retry = 0; retry < 4; retry++) {
      await delay(450);
      let response;
      try { response = await command('detail', page, card.index); }
      catch (error) {
        if (!/정보창/.test(error.message)) throw error;
        continue;
      }
      const { detail } = response;
      if (response.selectedCard?.index === card.index && detail?.source === 'visible-kakao-place-infowindow' &&
          detail.name === card.name && compareCuisine([row.source], [detail]).rows[0].status === 'matched') {
        card.placeId = detail.placeId; card.url = detail.url;
      }
      break;
    }
  }
  if ((await command('peek')).guard !== page.guard) throw Error('비교 중 카카오 목록이 바뀌었습니다.');
  return { ...compareCuisine(sources, cards), expectedCards: page.list.expectedCount, evidence: 'visible-page' };
}
