const key = 'kakao-cuisine-trial';
// A lost click acknowledgement is ambiguous. Persist the intent first and
// never replay a pending click. Verification is read-only on a new document.
const transitions = {
  open: ['ready', 'opened'],
  choose: ['opened', 'selected'],
  save: ['selected', 'save-pending'],
  verify: ['save-pending', 'saved'],
  remove: ['saved', 'remove-pending'],
  restore: ['remove-pending', 'restored'],
};
export function validateTrial(c) {
  if (!['status', 'search', 'inspect', 'open', 'choose', 'save', 'verify', 'remove', 'restore'].includes(c.operation))
    throw Error('지원하지 않는 시험 단계입니다.');
  if (c.operation === 'status') return;
  if (!/^[a-f0-9-]{36}$/.test(c.run ?? '') || !Number.isSafeInteger(c.expiresAt))
    throw Error('유효한 시험 연결과 실행 기한이 필요합니다.');
  if (c.operation === 'search' && (!/^[1-9]\d{0,16}$/.test(c.placeId ?? '') ||
      ![c.name, c.address].every(v => typeof v === 'string' && v.trim() && v.length < 150)))
    throw Error('시험 장소 정보가 필요합니다.');
}

export async function runTrial(command, api, tabId, stopped = () => false) {
  validateTrial(command);
  const { operation } = command;
  const connectionKey = 'totalmap-agent-connection';
  const storage = api.storage.local;
  const data = await storage.get([key, connectionKey]);
  const trial = data[key], config = data[connectionKey];
  if (!trial?.run || !config?.enabled || config.trial !== trial.run || trial.tabId !== tabId ||
      config.tabId !== tabId || config.provider !== 'kakao') throw Error('전용 시험 탭이 아닙니다.');
  const check = async () => {
    const tab = await api.tabs.get(tabId);
    const latest = await storage.get([key, connectionKey]);
    if (latest[key]?.run !== trial.run || latest[connectionKey]?.trial !== trial.run ||
        !latest[connectionKey]?.enabled || latest[connectionKey].tabId !== tabId ||
        stopped() || tab.frozen || tab.discarded || new URL(tab.url).origin !== 'https://map.kakao.com')
      throw Error('시험 전용 카카오맵 탭을 확인하세요.');
    if (operation !== 'status' && (command.run !== trial.run || command.expiresAt < Date.now() ||
        command.expiresAt > Date.now() + 90000)) throw Error('만료되거나 다른 시험입니다.');
  };
  await check();
  if (operation === 'status') return { run: trial.run, phase: trial.phase, placeId: trial.placeId, initialCount: trial.initialCount };
  if (operation === 'search') {
    if (trial.phase !== 'ready' || Date.now() - trial.startedAt > 3600000) throw Error('새 시험이 필요합니다.');
    const { name, address, placeId } = command;
    await storage.set({ [key]: { ...trial, name, address, placeId } });
    await api.tabs.update(tabId, { url: 'https://map.kakao.com/link/search/' + encodeURIComponent(name) });
    return { requested: 'search' };
  }
  if (!trial.placeId) throw Error('대상 장소가 없습니다.');
  const invoke = async (action, documentId) => {
    await check();
    const target = documentId ? { tabId, documentIds: [documentId] } : { tabId, frameIds: [0] };
    const [frame] = await api.scripting.executeScript({ target,
      func: inspectTrial, args: [trial, action] });
    if (frame?.frameId !== 0 || !frame.result || frame.result.error ||
        frame.result.placeId !== trial.placeId || (documentId && frame.documentId !== documentId))
      throw Error(frame?.result?.error || '지도 응답 없음');
    return { ...frame.result, documentId: frame.documentId };
  };
  if (operation === 'inspect') return invoke('inspect');
  const [required, next] = transitions[operation];
  if (trial.phase !== required) throw Error('시험 단계 불일치 · 중복 실행을 차단했습니다.');
  const record = async (phase, documentId, extra = {}) => {
    await check();
    await storage.set({ [key]: { ...trial, ...extra, phase, documentId, changedAt: Date.now() } });
  };
  if (operation === 'verify' || operation === 'restore') {
    const current = await invoke('inspect');
    if (trial.documentId && current.documentId === trial.documentId) {
      await check();
      await api.tabs.reload(tabId, { bypassCache: true });
      return { phase: trial.phase, reloading: true };
    }
  }
  const before = await invoke('check-' + operation);
  if (!before.loggedIn || !before.documentId || before.allowed !== operation)
    throw Error('시험 전제 조건 미확인 · 변경하지 않습니다.');
  if (operation === 'verify' || operation === 'restore') {
    if (!trial.documentId || before.documentId === trial.documentId)
      throw Error('새로고침한 지도에서 다시 확인하세요.');
    if (before.openMembership) {
      const result = await invoke('show-membership', before.documentId);
      if (result.clicked !== 'show-membership') throw Error('저장 목록 확인 실패');
      return { phase: trial.phase, viewingMembership: true };
    }
    if (!Number.isSafeInteger(trial.initialCount) || before.groupCount !== trial.initialCount + (operation === 'verify' ? 1 : 0))
      throw Error('시험 그룹의 개수 변화가 예상과 다릅니다.');
    await record(next, before.documentId);
    return { phase: next, placeId: trial.placeId, group: 'cuisine', count: before.groupCount };
  } else {
    if (['open', 'choose', 'save'].includes(operation) &&
        (!Number.isSafeInteger(trial.startedAt) || Date.now() - trial.startedAt > 3600000))
      throw Error('새 저장 시험 시간이 만료되었습니다.');
    if (operation !== 'open' && trial.documentId !== before.documentId)
      throw Error('시험 중 지도 문서가 변경되었습니다.');
    const extra = operation === 'choose' ? { initialCount: before.initialCount } : {};
    await record(operation + '-pending', before.documentId, extra);
    Object.assign(trial, extra);
    const result = await invoke(operation, before.documentId);
    if (result.clicked !== operation) throw Error('클릭 결과 미확인 · 재실행하지 마세요.');
    if (next !== operation + '-pending') await record(next, before.documentId);
  }
  return { phase: next, placeId: trial.placeId };
}

export function inspectTrial(trial, action) {
  const all = (selector, root = document) => Array.from(root.querySelectorAll(selector)).filter(el => el.getClientRects().length);
  const text = el => (el?.textContent || '').trim().replace(/\s+/g, ' ');
  // The pilot can accept a previously corroborated Kakao detail spelling.
  // Never strip a floor or unit from the browser card.
  const addressKey = s => s.normalize('NFC').trim().toLowerCase().replace(/\s*\([가-힣]{2,}\d*(?:동|읍|면|리)\)$/, '')
    .replace(/\s*,\s*/g, ',').replace(/(^|[ ,])b(\d+)층(?=[ ,]|$)/g, '$1지하$2층');
  const expected = trial.addresses?.map(addressKey);
  if (location.origin !== 'https://map.kakao.com' || new URL(location.href).searchParams.get('q') !== trial.name)
    return { error: '장소 검색 주소 불일치' };
  const cards = all('.placelist .PlaceItem').filter(card => {
    const links = all('a.numberofscore', card);
    const addr = text(all('.addr p', card)[0]);
    return text(all('a.link_name', card)[0]) === trial.name && (expected ? expected.includes(addressKey(addr)) : addr === trial.address) &&
      links.length === 1 && links[0].href.split('#')[0] === 'https://place.map.kakao.com/' + trial.placeId;
  });
  const loggedIn = document.body.classList.contains('LOGIN') && !all('.tit_login a').some(a => text(a) === '로그인');
  if (cards.length !== 1) return { error: '이름·주소·ID가 일치하는 단일 장소가 없습니다.' };
  const buttons = all('a.fav', cards[0]);
  if (buttons.length !== 1) return { error: '즐겨찾기 버튼 확인 실패' };
  const button = buttons[0];
  const nums = Array.from(button.querySelectorAll('.num'));
  const info = { loggedIn, placeId: trial.placeId, button: button.className,
    label: text(button).slice(0, 35), icon: all('span', button).map(e => e.className),
    card: cards[0].className, count: text(nums[0]), numNodes: nums.length,
    pressed: button.getAttribute('aria-pressed') };
  const empty = loggedIn && !info.count && button.className === 'fav' && info.label === '즐겨찾기' &&
    info.icon.includes('ico_fav') && nums.length === 1 && info.pressed !== 'true';
  const layers = all('.FavoriteManageView');
  const layer = layers.length === 1 ? layers[0] : null;
  const heading = layer && text(all('.layer_head strong.tit_interlock', layer)[0]);
  const savedRows = layer ? all('ul.list_folder > li.SAVED', layer) : [];
  const cuisine = layer ? all('ul.list_folder > li > a.link_folder', layer)
    .filter(a => text(all('strong.txt_folder', a)[0]) === 'cuisine') : [];
  const uniquePrivate = cuisine.length === 1 && all('.ico_lock', cuisine[0]).length === 1;
  if (action === 'open' || action === 'check-open') {
    if (!empty || layers.length) return { error: '미저장 확인 실패' };
    if (action === 'check-open') return { ...info, allowed: 'open' };
    button.click();
    return { ...info, opened: true, clicked: 'open' };
  }
  if (action === 'check-choose' || action === 'choose') {
    if (!empty || heading !== '그룹 선택') return { error: '그룹 선택창 확인 실패' };
    if (!uniquePrivate || cuisine[0].parentElement.className || savedRows.length ||
        all('.inner_favorite_layer', layer).length !== 1) return { error: '비공개 cuisine 그룹 확인 실패' };
    const count = text(all('.info_refer .num', cuisine[0])[0]).replaceAll(',', '');
    if (!/^\d+$/.test(count) || (action === 'choose' && trial.initialCount !== Number(count)))
      return { error: '그룹 개수 확인 실패' };
    if (action === 'check-choose') return { ...info, allowed: 'choose', initialCount: Number(count) };
    cuisine[0].click();
    return { ...info, clicked: 'choose' };
  }
  if (action === 'check-save' || action === 'save') {
    if (!empty || heading !== '그룹 선택' || !uniquePrivate || savedRows.length) return { error: '저장 전 장소 상태 변경' };
    const folders = all('ul.list_folder > li.ACTIVE', layer);
    const forms = all('.inner_favorite_layer form', layer);
    if (folders.length !== 1 || text(all('strong.txt_folder', folders[0])[0]) !== 'cuisine' ||
        all('.ico_lock', folders[0]).length !== 1 ||
        text(all('.info_refer .num', folders[0])[0]).replaceAll(',', '') !== String(trial.initialCount) ||
        forms.length !== 1 || text(all('.tit_interlock', forms[0])[0]) !== '즐겨찾기 저장')
      return { error: '선택한 cuisine 또는 저장 양식 불일치' };
    const fields = all('input.tf_save', forms[0]);
    const submit = all('.layer_foot button.btn_submit', forms[0]);
    if (fields.length !== 2 || fields[0].value !== trial.name || fields[0].placeholder !== trial.name ||
        fields[1].value !== '' || fields[1].placeholder !== '설명을 입력해 주세요.' ||
        submit.length !== 1 || submit[0].type !== 'submit' || submit[0].disabled || text(submit[0]) !== '완료')
      return { error: '저장 이름·설명·완료 버튼 확인 실패' };
    if (action === 'check-save') return { ...info, allowed: 'save' };
    submit[0].click();
    return { ...info, clicked: 'save' };
  }
  const single = loggedIn && info.count === '1' && info.button === 'fav ACTIVE' &&
    info.label === '즐겨찾기1' && nums.length === 1 && info.icon.includes('ico_fav');
  if (action === 'picker-open') {
    if (layers.length || !(single || empty)) return { error: '저장 표시를 확인할 수 없습니다.' };
    button.click();
    return { ...info, clicked: action };
  }
  if (action === 'picker-read') {
    if (!uniquePrivate || heading !== '그룹 선택' || all('.inner_favorite_layer', layer).length !== 1)
      return { error: '비공개 cuisine 그룹 선택창 확인 실패 ' + JSON.stringify({
        layers: layers.length, panels: layer && all('.inner_favorite_layer', layer).length,
        groupHeading: heading === '그룹 선택', cuisine: cuisine.length, private: uniquePrivate,
        saved: savedRows.length, empty, single, visible: document.visibilityState,
        dialogs: all('div').filter(el => /layer|popup|dialog|confirm/i.test(el.className)).map(el => el.className).slice(-10)
      }) };
    const count = text(all('.info_refer .num', cuisine[0])[0]).replaceAll(',', '');
    if (!/^\d+$/.test(count)) return { error: '그룹 개수 확인 실패' };
    const present = single && savedRows.length === 1 && savedRows[0] === cuisine[0].parentElement;
    const absent = empty && !savedRows.length && !cuisine[0].parentElement.className;
    return { ...info, membership: present ? 'present' : absent ? 'absent' : 'uncertain', total: Number(count) };
  }
  const verifying = trial.phase === 'save-pending';
  if (!layers.length && (verifying ? single : empty) &&
      ['check-verify', 'check-restore', 'show-membership'].includes(action)) {
    if (action !== 'show-membership') return { ...info, allowed: verifying ? 'verify' : 'restore', openMembership: true };
    button.click();
    return { ...info, clicked: 'show-membership' };
  }
  const savedGroup = uniquePrivate && savedRows.length === 1 && heading === '그룹 선택' && single &&
    text(all('strong.txt_folder', savedRows[0])[0]) === 'cuisine' &&
    all('.ico_lock', savedRows[0]).length === 1 &&
    text(all('.info_refer .num', savedRows[0])[0]).replaceAll(',', '') === String(trial.initialCount + 1);
  if (savedGroup && all('.inner_favorite_layer', layer).length === 1) {
    if (action === 'check-verify') return { ...info, allowed: 'verify', groupCount: trial.initialCount + 1 };
    if (action === 'check-remove') return { ...info, allowed: 'remove' };
    if (action === 'remove') {
      const links = all('a.link_folder', savedRows[0]);
      if (links.length !== 1) return { error: '저장 항목 확인 실패' };
      links[0].click();
      return { ...info, clicked: 'remove' };
    }
  }
  if (action === 'check-restore' && empty && heading === '그룹 선택' && !savedRows.length &&
      all('.inner_favorite_layer', layer).length === 1) {
    if (uniquePrivate && !cuisine[0].parentElement.className &&
        text(all('.info_refer .num', cuisine[0])[0]).replaceAll(',', '') === String(trial.initialCount))
      return { ...info, allowed: 'restore', groupCount: trial.initialCount };
  }
  if (action !== 'inspect') return { error: '이 단계의 카카오 화면이 검증되지 않았습니다.' };
  return { ...info, phase: trial.phase, empty, single, savedGroup, groupPicker: heading === '그룹 선택' };
}
