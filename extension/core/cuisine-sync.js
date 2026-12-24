import { inspectTrial } from './kakao-trial.js';

const key = 'cuisine-sync-run', binding = 'totalmap-agent-connection';
const id = value => typeof value === 'string' && /^[1-9]\d{0,16}$/.test(value);
const field = value => typeof value === 'string' && value.trim() && value.length < 150;
export function validateCuisineSync(c) {
  if (!/^[a-f0-9-]{36}$/.test(c.run) || !Number.isSafeInteger(c.expiresAt) || ![1, 2].includes(c.pass) ||
      !Array.isArray(c.items) || c.items.length !== 5) throw Error('동기화 범위가 잘못되었습니다.');
  const sources = new Set(), targets = new Set();
  for (const item of c.items) {
    if (!id(item?.sourceId) || sources.has(item.sourceId)) throw Error('네이버 ID 중복 또는 누락');
    sources.add(item.sourceId);
    if (item.mode === 'review') continue;
    if (!['check', 'add'].includes(item.mode) || !id(item.placeId) || targets.has(item.placeId) ||
        !field(item.name) || !Array.isArray(item.addresses) || !item.addresses.length ||
        item.addresses.length > 2 || !item.addresses.every(field) ||
        (item.mode === 'add' && (c.pass !== 1 || item.addresses.length !== 1)))
      throw Error('카카오 대상 확인 실패');
    targets.add(item.placeId);
  }
  if (c.items.filter(i => i.mode === 'add').length > (c.pass === 1 ? 1 : 0) || targets.size !== 4)
    throw Error('확인 대상 4곳과 보류 1곳만 가능합니다.');
}

// The second pass keeps the same identities but cannot submit any change.
export async function syncBatch(command, state, adapter, persist) {
  validateCuisineSync(command);
  const { items, pass } = command;
  const signature = JSON.stringify(items.map(({ mode, ...row }) => [mode === 'review', row]));
  const planned = items.find(i => i.mode === 'add')?.placeId;
  const retryBeforeSave = state.phase === 'checking' && state.pass === pass && signature === state.signature &&
    planned === state.planned && !state.verifiedId;
  if (state.pending || state.run !== command.run || (pass === 1 ? state.phase !== 'ready' && !retryBeforeSave :
      state.phase !== 'verified' || signature !== state.signature)) throw Error('이전 실행 상태 또는 대상이 다릅니다.');
  const rows = [];
  const update = async delta => {
    Object.assign(state, delta);
    await persist(structuredClone(state));
  };
  await update({ phase: 'checking', signature, pass, planned: planned ?? state.planned });
  // Check existing bookmarks before attempting the one permitted addition.
  const ordered = [...items].sort((a,b) => Number(a.mode === 'add') - Number(b.mode === 'add'));
  let count = null;
  for (const item of ordered) {
    const row = { sourceId: item.sourceId, placeId: item.placeId, status: 'review' };
    rows.push(row);
    if (item.mode === 'review') { row.reason = 'unconfirmed-match'; continue; }
    const before = await adapter.read(item);
    if (!Number.isSafeInteger(before.total) || before.total < 0 || (count !== null && count !== before.total))
      throw Error('시험 중 cuisine 개수가 변경되었습니다.');
    count = row.before = before.total;
    if (before.membership === 'present') row.status = 'existing';
    else if (item.mode === 'add' && before.membership === 'absent') {
      if (rows.some(r => r.reason === 'membership-changed')) throw Error('기존 목록과 다른 계정 또는 소속입니다.');
      await adapter.choose(item, before);
      await update({ pending: { placeId: item.placeId, before: count, at: Date.now() } });
      await adapter.save(item, before);
      const after = await adapter.read(item, before.documentId);
      if (!after.documentId || after.documentId === before.documentId ||
          after.membership !== 'present' || after.total !== count + 1)
        throw Error('저장 결과 미확인 · 재저장하지 마세요.');
      count = row.after = after.total;
      row.status = 'added';
      await update({ pending: null, verifiedId: item.placeId });
    } else row.reason = 'membership-changed';
    if (pass === 2 && state.first.some(r => r.placeId === row.placeId && r.status !== 'review') &&
        row.status !== 'existing') throw Error('두 번째 조회에서 저장 상태가 다릅니다.');
  }
  if (pass === 2 && state.total !== count) throw Error('재실행 전후 개수가 다릅니다.');
  await update(pass === 1 ? { phase: 'verified', first: rows, total: count } : { phase: 'complete', second: rows });
  const sum = status => rows.filter(r => r.status === status).length;
  return { pass, rows, total: count, added: sum('added'), existing: sum('existing'), review: sum('review') };
}

export async function runCuisineSync(command, api, tabId, report, stopped) {
  validateCuisineSync(command);
  const storage = api.storage.local;
  const state = (await storage.get(key))[key];
  async function guard() {
    const cfg = (await storage.get(binding))[binding], tab = await api.tabs.get(tabId);
    if (stopped() || cfg?.sync !== command.run || !cfg.enabled || cfg.provider !== 'kakao' ||
        cfg.tabId !== tabId || state?.tabId !== tabId || tab.frozen || tab.discarded ||
        new URL(tab.url).origin !== 'https://map.kakao.com' || Date.now() > command.expiresAt ||
        command.expiresAt > Date.now() + 300000 || !(Date.now() - state.startedAt < 3600000))
      throw Error('전용 탭, 연결 또는 시험 기한을 확인하세요.');
    return tab;
  }
  await guard();
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function probe(item, action, doc, initialCount) {
    await guard();
    const target = doc ? { tabId, documentIds: [doc] } : { tabId, frameIds: [0] };
    const [frame] = await api.scripting.executeScript({ target, func: inspectTrial, args: [{
      name: item.name, addresses: item.addresses, address: item.addresses[0], placeId: item.placeId, initialCount
    }, action] });
    if (frame?.frameId !== 0 || !frame.documentId || (doc && frame.documentId !== doc))
      throw Error('지도 문서 변경');
    const data = frame.result;
    if (data?.error) return { error: data.error };
    if (!data?.loggedIn || data.placeId !== item.placeId) throw Error('카카오 로그인 또는 대상 불일치');
    return { ...data, documentId: frame.documentId };
  }
  async function poll(item, action, doc, accept, total) {
    const end = Date.now() + 18000;
    let value;
    do {
      await wait(450);
      const tab = await guard();
      if (tab.status !== 'complete') continue;
      value = await probe(item, action, doc, total);
      if (!value.error && accept(value)) return value;
    } while (Date.now() < end);
    throw Error(value?.error ?? '카카오 화면 대기 시간 초과 · ' + action);
  }
  async function click(item, action, doc, total) {
    const result = await probe(item, action, doc, total);
    if (result.clicked !== action) throw Error(result.error ?? '동작 미확인 · ' + action);
  }
  let index = 0;
  const adapter = {
    async read(item, previous) {
      await report({ type: 'progress', count: previous ? index : ++index,
        list: { name: item.name, expectedCount: command.items.filter(i => i.mode !== 'review').length },
        status: previous ? '저장 후 재조회' : command.pass + '차 소속 확인' });
      await guard();
      if (previous) {
        await poll(item, 'inspect', previous, r => r.single && !r.groupPicker);
        await guard();
        await api.tabs.reload(tabId, { bypassCache: true });
      } else {
        await api.tabs.update(tabId, { url: 'https://map.kakao.com/link/search/' + encodeURIComponent(item.name) });
      }
      let stable;
      const view = await poll(item, 'inspect', null, r => {
        if (r.documentId === previous || !(r.single || r.empty) || r.groupPicker) return false;
        const sig = r.documentId + ':' + r.single;
        if (stable?.sig !== sig) stable = { sig, at: Date.now() };
        return Date.now() - stable.at >= 1600;
      });
      await click(item, 'picker-open', view.documentId);
      return poll(item, 'picker-read', view.documentId, r => r.membership !== 'uncertain');
    },
    async choose(item, { documentId, total }) {
      await click(item, 'choose', documentId, total);
      await poll(item, 'check-save', documentId, r => r.allowed === 'save', total);
    },
    save: (item, { documentId, total }) => click(item, 'save', documentId, total),
  };
  return syncBatch(command, state, adapter, async snapshot => {
    await guard();
    await storage.set({ [key]: snapshot });
  });
}
