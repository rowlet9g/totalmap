// Read-only navigation and the user's requested sort change. No save/edit/menu
// mutations, no arbitrary selectors, scripts, URLs, storage or network internals.
export function inspectNaverNavigation(request = {}) {
  if (location.hostname !== 'pages.map.naver.com' || !location.pathname.startsWith('/save-pages/pc/')) return null;
  const text = node => String(node?.textContent || '').replace(/\s+/g, ' ').trim();
  const rendered = node => {
    if (!node.getClientRects().length) return false;
    for (let parent = node; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (style.display === 'none' || ['hidden', 'collapse'].includes(style.visibility) || style.opacity === '0') return false;
    }
    return true;
  };
  const has = (node, prefix) => Array.from(node.classList).some(cls => cls.startsWith(prefix));
  const sourceUrl = location.origin + location.pathname;
  const fail = issue => ({ sourceUrl, issue });
  const unavailableText = '폐업했거나 정보가 없는 장소입니다.';
  const notices = Array.from(document.querySelectorAll('div')).filter(node => rendered(node) &&
    has(node, '_unvailable_popup_content_') && text(node) === unavailableText);
  if (request.action === 'dismiss-unavailable') {
    if (notices.length !== 1) return fail('확인된 장소 정보 안내창 한 개가 없습니다.');
    let popup = notices[0].parentElement;
    while (popup && !Array.from(popup.classList).some(cls => /^_popup_[a-z0-9]+_\d+$/.test(cls))) popup = popup.parentElement;
    if (!popup) return fail('장소 정보 안내창 영역을 확인하지 못했습니다.');
    const acknowledgments = Array.from(popup.querySelectorAll('button')).filter(node => rendered(node) &&
      has(node, '_popup_button_') && text(node) === '확인');
    if (acknowledgments.length !== 1) return fail('장소 정보 안내창의 확인 버튼 한 개를 찾지 못했습니다.');
    acknowledgments[0].click();
    return { sourceUrl, unavailableNoticeDismissed: true, notice: unavailableText };
  }
  if (notices.length && request.action && request.action !== 'peek') return fail('장소 정보 안내창을 닫은 뒤 목록 탐색을 재개해야 합니다.');
  const buttons = Array.from(document.querySelectorAll('button')).filter(rendered);
  const sortButtons = buttons.filter(node => has(node, '_btn_filter_'));
  const backButtons = buttons.filter(node => has(node, '_view_all_list_btn_') && text(node) === '전체 리스트 보기');
  const choices = buttons.filter(node => ['최신순', '장소명순'].includes(text(node)));
  const nameChoices = choices.filter(node => text(node) === '장소명순');
  if (request.action === 'sort-open') {
    if (sortButtons.length !== 1) return fail('정렬 선택 버튼을 확인하지 못했습니다.');
    if (sortButtons[0].getAttribute('aria-expanded') !== 'true') sortButtons[0].click();
  } else if (request.action === 'sort-select') {
    if (sortButtons.length !== 1) return fail('정렬 영역이 바뀌었습니다.');
    if (text(sortButtons[0]) !== '장소명순') {
      if (nameChoices.length !== 1) return fail('장소명순 선택 항목 한 개를 확인하지 못했습니다. 정렬 메뉴 구조를 다시 확인해야 합니다.');
      nameChoices[0].click();
    }
  } else if (request.action === 'sort-latest') {
    if (sortButtons.length !== 1) return fail('정렬 영역이 바뀌었습니다.');
    if (text(sortButtons[0]) !== '최신순') {
      const latestChoices = choices.filter(node => text(node) === '최신순');
      if (sortButtons[0].getAttribute('aria-expanded') !== 'true' || latestChoices.length !== 1)
        return fail('열린 정렬 메뉴의 최신순 선택 항목 한 개를 확인하지 못했습니다.');
      latestChoices[0].click();
    }
  } else if (request.action === 'all-lists') {
    if (backButtons.length !== 1) return fail('전체 리스트 보기 버튼을 확인하지 못했습니다.');
    backButtons[0].click();
  }
  const names = ['내 장소', 'cuisine', 'cafeteria', 'bar'];
  const catalog = [];
  if (location.pathname === '/save-pages/pc/all-list') {
    // Actual 2026-10-08 folder DOM: ul > li > title button, with a span title.
    // The separate three-dots button and outside headings are never targets.
    const lists = Array.from(document.querySelectorAll('ul')).filter(node => rendered(node) && has(node, '_folder_list_'));
    for (const list of lists) for (const item of Array.from(list.children)) {
      if (item.tagName !== 'LI' || !has(item, '_folder_list_item_') || !rendered(item)) continue;
      const targets = Array.from(item.children).filter(node => node.tagName === 'BUTTON' && has(node, '_list_item_') && rendered(node));
      if (targets.length !== 1) continue;
      const target = targets[0];
      const titles = Array.from(target.querySelectorAll('span')).filter(node => rendered(node) && has(node, '_name_') &&
        has(node.parentElement, '_name_wrap_'));
      if (titles.length !== 1 || !names.includes(text(titles[0]))) continue;
      catalog.push({ node: target, name: text(titles[0]), tag: 'button', classes: Array.from(target.classList).join(' ').slice(0, 160) });
    }
  } else if (!/\/detail-list\//.test(location.pathname)) {
    // Only visible, exact known folder titles outside a detail-list can select
    // a folder. Unknown folder DOM fails rather than inventing folder IDs.
    const titles = [...document.querySelectorAll('strong'), ...document.querySelectorAll('h2'), ...document.querySelectorAll('h3')]
      .filter(node => rendered(node) && names.includes(text(node)));
    for (const title of titles) {
      let target = title;
      for (let depth = 0; target && depth < 6; depth++, target = target.parentElement) {
        if (['BUTTON', 'A'].includes(target.tagName) || target.getAttribute('role') === 'button') break;
      }
      if (!target || !rendered(target) || !(['BUTTON', 'A'].includes(target.tagName) || target.getAttribute('role') === 'button')) continue;
      if (catalog.some(item => item.node === target)) continue;
      catalog.push({ node: target, name: text(title), tag: target.tagName.toLowerCase(),
        classes: Array.from(target.classList).join(' ').slice(0, 160) });
    }
  }
  if (request.action === 'select-folder') {
    if (!names.includes(request.name)) return fail('대상 네 목록 이외에는 선택하지 않습니다.');
    const candidates = catalog.filter(item => item.name === request.name);
    if (candidates.length !== 1) return fail('목록 제목과 선택 버튼 한 개를 확정하지 못했습니다. 목록 구조를 확인해야 합니다.');
    candidates[0].node.click();
  } else if (request.action && !['peek', 'sort-open', 'sort-select', 'sort-latest', 'all-lists'].includes(request.action)) return fail('지원하지 않는 탐색 동작입니다.');
  return { sourceUrl, sort: sortButtons.length === 1 ? text(sortButtons[0]) : null,
    unavailableNotice: notices.length ? unavailableText : null,
    noticeVisibility: notices.flatMap(node => {
      const chain = [];
      for (let parent = node; parent && chain.length < 8; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        chain.push({ tag: parent.tagName.toLowerCase(), classes: Array.from(parent.classList).join(' ').slice(0, 160),
          display: style.display, visibility: style.visibility, opacity: style.opacity, pointerEvents: style.pointerEvents });
      }
      return chain;
    }),
    sortChoices: choices.map(node => ({ tag: node.tagName.toLowerCase(), classes: Array.from(node.classList).join(' ').slice(0, 160), name: text(node) })),
    canOpenAllLists: backButtons.length === 1, folders: catalog.map(({ node, ...item }) => item) };
}
