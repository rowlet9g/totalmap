// Serialized injection, scoped to the saved-list DOM observed in the user's diagnostics.
// A card key is a navigation locator, NEVER a place ID or cross-service match.
export function inspectNaverSavedList(request = {}) {
  if (location.hostname !== 'pages.map.naver.com') return null;
  const match = location.pathname.match(/^\/save-pages\/pc\/detail-list\/([a-f0-9]{32})\/?$/);
  if (!match) return null;
  const sourceUrl = location.origin + location.pathname;
  const fail = issue => ({ sourceUrl, issue });
  const text = node => String(node?.textContent || '').replace(/\s+/g, ' ').trim();
  // One synchronous read, before any click/scroll at the end: ancestors shared
  // by hundreds of cards need their computed style checked only once.
  const styleShown = new WeakMap(), boxShown = new WeakMap();
  const rendered = node => {
    if (!boxShown.has(node)) boxShown.set(node, !!node.getClientRects().length);
    if (!boxShown.get(node)) return false;
    const path = []; let shown = true;
    for (let parent = node; parent; parent = parent.parentElement) {
      if (styleShown.has(parent)) { shown = styleShown.get(parent); break; }
      path.push(parent);
      const style = getComputedStyle(parent);
      if (style.display === 'none' || ['hidden', 'collapse'].includes(style.visibility) || style.opacity === '0') { shown = false; break; }
    }
    for (const parent of path) styleShown.set(parent, shown);
    return shown;
  };
  const has = (node, prefix) => Array.from(node.classList).some(cls => cls.startsWith(prefix));
  // Reject unrelated nodes before costly layout/style reads. Large saved lists
  // contain thousands of decorative divs that cannot be any requested field.
  const find = (root, tag, prefix) => Array.from(root.querySelectorAll(tag)).filter(node => has(node, prefix) && rendered(node));
  if (find(document, 'div', '_unvailable_popup_content_').some(node => text(node) === '폐업했거나 정보가 없는 장소입니다.'))
    return { ...fail('네이버의 폐업·정보 없음 안내창이 열려 있어 목록 읽기를 중단했습니다. 안내창을 확인한 뒤 재개해야 합니다.'),
      issueCode: 'NAVER_UNAVAILABLE_NOTICE' };
  const titles = find(document, 'h1', '_list_title_');
  const info = find(document, 'div', '_list_info_item_').filter(node =>
    Array.from(node.querySelectorAll('span')).some(span => has(span, '_blind_') && text(span) === '저장된 장소 수'));
  if (titles.length !== 1 || info.length !== 1) return fail('저장 목록 이름·표시 개수 영역을 확인하지 못했습니다.');
  const counts = Array.from(info[0].querySelectorAll('span')).map(text).filter(value => /^[\d,]+개$/.test(value));
  if (counts.length !== 1) return fail('저장 목록의 표시 개수를 확정하지 못했습니다.');
  const expectedCount = Number(counts[0].replace(/[,개]/g, ''));
  if (!Number.isSafeInteger(expectedCount) || expectedCount < 0 || expectedCount > 100000) return fail('목록 개수가 예상 범위를 벗어났습니다.');
  const filters = find(document, 'button', '_btn_category_').filter(node => has(node, '_is_selected_'));
  const sorts = find(document, 'button', '_btn_filter_');
  if (filters.length !== 1 || text(filters[0]) !== '전체' || sorts.length !== 1) return fail('목록의 전체 필터·정렬 상태를 확인하지 못했습니다. 전체 필터로 실행하세요.');
  const lists = find(document, 'ul', '_place_card_list_');
  const scrolls = find(document, 'div', '_scroll_container_');
  if (lists.length !== 1 || scrolls.length !== 1) return fail('장소 카드 목록·스크롤 영역을 확인하지 못했습니다.');
  // A class named scroll_container can be a full-height wrapper with no scrolling.
  // Select the nearest actual scrolling ancestor of THIS validated list, or its document.
  const wrapper = scrolls[0], ancestors = [];
  for (let node = lists[0]; node; node = node.parentElement) ancestors.push(node);
  if (!ancestors.includes(wrapper)) return fail('장소 카드 목록이 확인된 저장 영역 밖에 있습니다.');
  const rootScroll = document.scrollingElement;
  if (rootScroll && !ancestors.includes(rootScroll)) ancestors.push(rootScroll);
  const dimensions = node => ({ top: Number(node.scrollTop) || 0, height: Number(node.scrollHeight) || 0,
    viewport: Number(node.clientHeight) || 0 });
  const overflow = node => getComputedStyle(node).overflowY;
  const scrollable = node => {
    const size = dimensions(node);
    return size.viewport > 0 && size.height > size.viewport + 2 &&
      (node === rootScroll || /^(auto|scroll|overlay)$/.test(overflow(node)));
  };
  const scroll = ancestors.find(scrollable) || ancestors.find(node =>
    dimensions(node).viewport > 0 && /^(auto|scroll|overlay)$/.test(overflow(node))) || rootScroll;
  if (!scroll || !(scroll.clientHeight > 0) || scroll.scrollHeight < scroll.clientHeight)
    return fail('실제로 움직이는 목록 스크롤 영역을 확인하지 못했습니다.');
  const describe = node => ({ tag: node.tagName.toLowerCase(), classes: Array.from(node.classList).join(' ').slice(0, 160),
    kind: node === rootScroll ? 'document' : 'ancestor', overflowY: overflow(node), ...dimensions(node) });
  const scrollBefore = dimensions(scroll);
  let requestedTop = null;
  const domNodes = Array.from(lists[0].querySelectorAll('li[role="button"]')).filter(node =>
    node.parentElement === lists[0] && has(node, '_place_info_card_'));
  const nodes = domNodes.filter(rendered);
  const cards = [];
  for (const [index, node] of nodes.entries()) {
    const mainTitles = find(node, 'strong', '_main_title_');
    const names = mainTitles.length === 1 ? Array.from(mainTitles[0].children).filter(child =>
      child.tagName === 'SPAN' && !has(child, '_blind_') && rendered(child)) : [];
    const areas = find(node, 'div', '_place_info_area_');
    const fields = areas.length === 1 ? find(areas[0], 'span', '_place_info_item_').map(text).filter(Boolean) : [];
    // Read only the known title field. Its direct text can replace the visible
    // span, but never use the whole card (which can include a private note).
    const directTitle = mainTitles.length === 1 ? Array.from(mainTitles[0].childNodes || [])
      .filter(child => child.nodeType === 3).map(text).join(' ').trim() : '';
    let name = names.length === 1 ? text(names[0]) : names.length === 0 ? directTitle : '';
    // Observed cafeteria titles have an empty aria-hidden visual span and one
    // accessibility title. Use that scoped label only when the visual/direct
    // title is empty; ambiguous spans or conflicting text remain unreadable.
    if (!name && !directTitle && names.length === 1 && names[0].getAttribute('aria-hidden') === 'true') {
      const accessibleNames = Array.from(mainTitles[0].children).filter(child =>
        child.tagName === 'SPAN' && has(child, '_blind_'));
      if (accessibleNames.length === 1) name = text(accessibleNames[0]);
    }
    const candidateAddress = fields.at(-1) || '';
    // A missing list address does not prevent reading the actual detail address.
    const listedAddress = candidateAddress.length <= 400 &&
      !/^(영업 중|영업 전|영업 종료|영업시간 정보 없음|휴무|폐업)$/.test(candidateAddress) ? candidateAddress : '';
    const card = { index, name: name.length <= 180 ? name : '', listedAddress,
      key: name && name.length <= 180 ? JSON.stringify([name, listedAddress]) : null };
    if (!card.key) {
      card.issue = '카드의 장소 이름 표시를 확인하지 못했습니다.';
      card.issueCode = 'CARD_NAME_UNAVAILABLE';
      card.diagnostic = { titleCount: mainTitles.length, nameSpanCount: names.length, addressFieldCount: fields.length,
        directTitle, titleTexts: mainTitles.map(text), nameSpanTexts: names.map(text),
        titleChildren: mainTitles.slice(0, 2).flatMap(title => Array.from(title.children).slice(0, 8)
          .map(child => ({ tag: child.tagName.toLowerCase(), classes: Array.from(child.classList).join(' ').slice(0, 120),
            ariaHidden: child.getAttribute('aria-hidden') }))) };
    }
    cards.push(card);
  }
  if (cards.length > 2000) return fail('한 화면의 카드 수가 예상 범위를 초과했습니다.');
  const keyCounts = new Map();
  for (const card of cards) if (card.key) keyCounts.set(card.key, (keyCounts.get(card.key) || 0) + 1);
  for (const card of cards) {
    if (card.key && keyCounts.get(card.key) > 1) {
      card.issue = '같은 이름·표시 주소의 카드가 중복되어 이 카드는 안전하게 선택할 수 없습니다.';
      card.issueCode = 'CARD_LOCATOR_AMBIGUOUS'; card.key = null;
    }
    // This is a diagnostic reference, not a stable identity or a place ID.
    if (card.issue) card.issueKey = JSON.stringify([card.index, card.name, card.listedAddress, card.issueCode]);
  }
  const list = { id: match[1], name: text(titles[0]), expectedCount, sort: text(sorts[0]), sourceUrl };
  if (request.expected && ['id', 'name', 'expectedCount', 'sort'].some(key => request.expected[key] !== list[key]))
    return fail('수집 도중 목록·개수·정렬이 바뀌었습니다. 변경된 목록은 새 작업으로 시작하세요.');
  if (request.action === 'click') {
    const card = cards[request.card?.index];
    if (!card || card.issue || !card.key || card.key !== request.card.key)
      return { ...fail('선택 직전 장소 카드가 바뀌거나 안전하게 선택할 수 없습니다.'), issueCode: 'CARD_SELECTION_CHANGED' };
    // Click only the validated card itself; never a menu, save, edit or delete button.
    nodes[card.index].scrollIntoView({ block: 'nearest' });
    nodes[card.index].click();
  } else if (request.action === 'rewind') { requestedTop = 0; scroll.scrollTop = 0; }
  else if (request.action === 'advance') {
    requestedTop = Math.min(scroll.scrollHeight - scroll.clientHeight, scroll.scrollTop + Math.max(1, Math.floor(scroll.clientHeight * 0.7)));
    scroll.scrollTop = requestedTop;
  } else if (request.action === 'bottom') {
    requestedTop = Math.max(0, scroll.scrollHeight - scroll.clientHeight);
    scroll.scrollTop = requestedTop;
  } else if (request.action === 'load-more') {
    // Leave the bottom, then the caller returns to it after layout/observer delivery.
    // This re-enters the loading boundary instead of repeatedly assigning the same offset.
    requestedTop = Math.max(0, scroll.scrollHeight - scroll.clientHeight - Math.ceil(scroll.clientHeight * 1.25));
    scroll.scrollTop = requestedTop;
  }
  else if (request.action && request.action !== 'peek') return fail('알 수 없는 목록 읽기 동작입니다.');
  return { list, cards, domCardCount: domNodes.length, unrenderedCardCount: domNodes.length - nodes.length,
    scroll: { top: scroll.scrollTop, height: scroll.scrollHeight, viewport: scroll.clientHeight,
    atEnd: scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 2,
    owner: describe(scroll), before: scrollBefore, requestedTop,
    candidates: ancestors.filter(node => dimensions(node).viewport > 0).slice(0, 12).map(describe),
    visibility: document.visibilityState || 'unknown' } };
}
