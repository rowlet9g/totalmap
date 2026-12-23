// Serialized into the bound Kakao tab. Selectors come from the user's
// 2026-10-30 cuisine diagnostic, not Naver selectors or private app state.
export function inspectKakaoSavedList(request = {}) {
  // Chromium may omit result when an injected function throws. Preserve the
  // actual field failure so the bridge cannot reduce it to an empty response.
  try { return inspect(); }
  catch (error) { return { kind: 'kakao-probe-error', error: error.message }; }
  function inspect() {
  if (location.hostname !== 'map.kakao.com') return null;
  const action = request.action ?? 'peek';
  if (!['peek', 'page', 'sort-open', 'sort-select', 'open-card', 'detail'].includes(action)) throw Error('허용되지 않은 카카오 목록 동작입니다.');
  const visible = node => node.getClientRects().length > 0;
  const all = (root, selector) => Array.from(root.querySelectorAll(selector)).filter(visible);
  const one = (root, selector, label) => {
    const nodes = all(root, selector);
    if (nodes.length !== 1) throw Error(`${label} 한 개를 확인하지 못했습니다.`);
    return nodes[0];
  };
  const text = node => (node.textContent || '').replace(/\s+/g, ' ').trim();
  const has = (node, cls) => String(node.getAttribute('class') || '').split(/\s+/).includes(cls);
  const directory = one(document, '.FavoriteListView .favorite_directory', '카카오 저장 목록');
  const summary = one(directory, '.FavoriteDetailSummary', '목록 머리글');
  const name = text(one(summary, 'h4.tit_summary', '목록 이름'));
  if (!['기본 그룹', 'cuisine', 'cafeteria', 'bar'].includes(name)) throw Error('대상 카카오 저장 목록이 아닙니다.');
  const filters = all(summary, '.info_summary .FilterSelectBoxView');
  if (filters.length !== 2) throw Error('목록 필터와 정렬을 구별하지 못했습니다.');
  const filterLabel = one(filters[0], 'a.label', '목록 필터');
  const filter = text(one(filterLabel, 'span', '선택 필터'));
  const countText = text(one(filterLabel, 'em.num', '표시 장소 수'));
  if (!/^(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)$/.test(countText)) throw Error('표시 장소 수를 확인하지 못했습니다.');
  const expectedCount = Number(countText.replaceAll(',', ''));
  if (!Number.isSafeInteger(expectedCount)) throw Error('표시 장소 수가 너무 큽니다.');
  const sortControl = one(filters[1], 'a.label', '정렬 선택');
  const sort = text(one(sortControl, 'span', '현재 정렬'));
  if (filter !== '전체') throw Error('카카오 목록의 전체 필터에서 실행해야 합니다.');
  if (!sort || sort.length > 40) throw Error('현재 정렬을 확인하지 못했습니다.');
  const body = one(directory, '.FavoriteBodyList', '목록 본문');
  const nodes = all(body, 'ul.list_detail > li.FavoriteDetailItem');
  const linkNodes = [];
  const cards = nodes.map((node, index) => {
    const link = one(node, '.FavoriteInformationBundle .tit_directory .txt_directory a.link_txt', `${index + 1}번째 장소 이름`);
    const name = text(link);
    const address = text(one(node, '.FavoriteInformationBundle .desc_directory span.desc_region', `${index + 1}번째 장소 주소`));
    if (!name || name.length > 200 || !address || address.length > 200) throw Error(`${index + 1}번째 장소의 이름·주소가 비어 있거나 잘렸습니다.`);
    linkNodes.push(link);
    const href = link.getAttribute('href');
    let placeId = null, url = null;
    const linkKind = !href ? 'missing' : href.startsWith('#') ? 'fragment' : /^javascript:/i.test(href) ? 'script-handler' : 'url';
    if (linkKind === 'url') {
      try {
        const target = new URL(href, location.href);
        if (['http:', 'https:'].includes(target.protocol)) {
          if (target.hostname === 'place.map.kakao.com' && /^\/[1-9]\d*\/?$/.test(target.pathname))
            placeId = target.pathname.split('/')[1];
          else if (target.hostname === 'map.kakao.com' && /^[1-9]\d*$/.test(target.searchParams.get('itemId') || ''))
            placeId = target.searchParams.get('itemId');
        }
      } catch { /* Unrecognized links are evidence gaps, not invented IDs. */ }
    }
    if (placeId) url = `https://place.map.kakao.com/${placeId}`;
    return { index, name, address, placeId, url, linkKind };
  });
  if (cards.length > expectedCount || (expectedCount > 0 && !cards.length)) throw Error('표시 장소 수와 현재 카드 수가 맞지 않습니다.');
  const pageLinks = all(body, '.pages .pageWrap a');
  const pageNumbers = pageLinks.map(link => {
    const value = text(link);
    if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) throw Error('페이지 번호를 확인하지 못했습니다.');
    return Number(value);
  });
  if (new Set(pageNumbers).size !== pageNumbers.length) throw Error('페이지 번호가 중복됐습니다.');
  const activePages = pageLinks.filter(link => has(link, 'ACTIVE'));
  if (pageLinks.length && activePages.length !== 1) throw Error('선택된 페이지를 확인하지 못했습니다.');
  // No pagination is not proof of a one-page complete list.
  const currentPage = activePages.length ? Number(text(activePages[0])) : null;
  const source = new URL(location.href);
  const result = { kind: 'kakao-saved-list-observation', provider: 'kakao', complete: false,
    sourceUrl: source.origin + source.pathname,
    queryKeys: [...new Set(source.searchParams.keys())].sort(), hashPresent: Boolean(source.hash),
    list: { id: null, name, expectedCount, filter, sort, identityVerified: false },
    pagination: { currentPage, pageNumbers }, cards, notesExcluded: true };
  // An exact page-content guard prevents stale-index clicks after a sort,
  // category/page change or a same-sized list replacement. It is not a list ID.
  result.guard = JSON.stringify([result.sourceUrl, result.list, result.pagination, cards]);
  if (action === 'peek') return result;
  if (typeof request.guard !== 'string' || request.guard !== result.guard) throw Error('카카오 목록이 바뀌었습니다. 새로 읽은 화면에서 다시 시작해야 합니다.');
  if (action === 'detail') {
    if (!Number.isInteger(request.index) || request.index < 0 || request.index >= cards.length) throw Error('현재 페이지의 장소 순번이 필요합니다.');
    const popup = one(document, '.PlaceInfoWindow', '선택한 장소 정보창');
    const detailName = text(one(popup, '.head_tooltip .placename a.name', '정보창 장소 이름'));
    const address = text(one(popup, '.content_place p.address', '정보창 장소 주소'));
    // In the live 10/30 info window the name anchor carries the place URL;
    // the two links labelled detail both point to map.kakao.com/# instead.
    const link = one(popup, '.head_tooltip .placename a.name', '정보창 장소 링크');
    let detailUrl;
    try { detailUrl = new URL(link.getAttribute('href'), location.href); } catch { throw Error('정보창 상세 링크를 확인하지 못했습니다.'); }
    const match = detailUrl.pathname.match(/^\/([1-9]\d*)\/?$/);
    if (!['http:', 'https:'].includes(detailUrl.protocol) || detailUrl.hostname !== 'place.map.kakao.com' || !match)
      throw Error('명시적인 카카오 장소 ID가 있는 상세 링크가 아닙니다.');
    if (detailName !== cards[request.index].name) throw Error('선택 카드와 정보창의 장소 이름이 다릅니다.');
    if (!address || address.length > 200) throw Error('정보창의 장소 주소가 비어 있거나 잘렸습니다.');
    return { kind: 'kakao-place-observation', provider: 'kakao', complete: false, list: result.list,
      pagination: result.pagination, selectedCard: cards[request.index], notesExcluded: true,
      detail: { placeId: match[1], name: detailName, address,
        url: `https://place.map.kakao.com/${match[1]}`, source: 'visible-kakao-place-infowindow' } };
  }
  let target;
  if (action === 'page') {
    if (!Number.isInteger(request.page) || request.page === currentPage) throw Error('다른 페이지 번호가 필요합니다.');
    target = pageLinks[pageNumbers.indexOf(request.page)];
    if (!target || !has(target, 'INACTIVE')) throw Error('화면에서 확인한 페이지 버튼만 선택할 수 있습니다.');
  } else if (action === 'sort-open') target = sortControl;
  else if (action === 'sort-select') {
    // Observed in the 2026-10-30 connected menu diagnostic. Only the site's
    // own name-order option is allowed; no locally sorted substitute.
    const options = all(filters[1], 'ul.list_opt > li > a').filter(node => text(node) === '이름순');
    if (options.length !== 1) throw Error('열린 정렬 메뉴의 이름순 항목을 확인하지 못했습니다.');
    target = options[0];
  }
  else {
    if (!Number.isInteger(request.index) || request.index < 0 || request.index >= cards.length) throw Error('현재 페이지의 장소 순번이 필요합니다.');
    target = linkNodes[request.index];
  }
  target.click();
  return { ...result, requestedAction: action, clicked: true,
    // click() is not proof that navigation or detail loading has completed.
    transitionVerified: false, selectedPage: request.page ?? null,
    selectedCard: action === 'open-card' ? cards[request.index] : null };
  }
}
