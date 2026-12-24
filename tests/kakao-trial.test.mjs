import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { dom } from './helpers/dom.mjs';
import { inspectTrial, runTrial } from '../extension/core/kakao-trial.js';
import { validateAgentCommand } from '../extension/core/local-agent.js';

const trial = { run: crypto.randomUUID(), tabId: 42, phase: 'ready', startedAt: Date.now(),
  placeId: '111', name: '테스트 식당', address: '서울 예시구 예시로 1' };
const cmd = operation => ({ id: 'example', action: 'kakao-trial', operation, run: trial.run, expiresAt: Date.now() + 20000 });
function fixture() {
  const clicks = [];
  const name = dom({ tag: 'a', cls: 'link_name', text: trial.name });
  const address = dom({ tag: 'p', text: trial.address });
  const link = dom({ tag: 'a', cls: 'numberofscore' });
  link.href = 'https://place.map.kakao.com/111#review';
  const count = dom({ tag: 'span', cls: 'num' });
  const fav = dom({ tag: 'a', cls: 'fav', children: [
    dom({ tag: 'span', cls: 'ico_fav', text: '즐겨찾기' }), count] });
  fav.click = () => clicks.push('favorite');
  const card = dom({ tag: 'li', cls: 'PlaceItem', children: [name, dom({ cls: 'addr', children: [address] }), link, fav] });
  const list = dom({ cls: 'placelist', children: [card] });
  const document = dom({ children: [list] });
  document.body = { classList: { contains: cls => cls === 'LOGIN' } };
  for (const n of [fav, ...fav.children, card]) n.className = n.cls;
  const location = new URL('https://map.kakao.com/?q=' + encodeURIComponent(trial.name));
  const run = (action = 'open') => vm.runInNewContext('(' + inspectTrial.toString() + ')(trial,action)',
    { document, location, trial, action, URL });
  return { run, clicks, document, link, name, fav, list, card, location, count, address };
}
test('trial validates the exact query, address and explicit place link before opening a bookmark editor', () => {
  const x = fixture(); assert.equal(x.run().opened, true); assert.deepEqual(x.clicks, ['favorite']);
  for (const change of [s => s.document.body.classList.contains = () => false, s => s.link.href = 'https://place.map.kakao.com/112',
    s => s.name.hidden = true, s => s.address.hidden = true, s => s.list.children.push(s.card),
    s => s.location.search = '?q=another', s => s.fav.className = 'fav ACTIVE',
    s => s.count.children.push(dom({ text: '1' }))]) {
    const f = fixture(); change(f); assert(f.run().error); assert.deepEqual(f.clicks, []);
  }
});
function setup() {
  const store = { 'kakao-cuisine-trial': structuredClone(trial),
    'totalmap-agent-connection': { trial: trial.run, enabled: true, tabId: 42, provider: 'kakao' } };
  const tab = { url: 'https://map.kakao.com/' }, events = [];
  const api = { tabs: { get: async () => tab, update: async (id, opts) => events.push(opts.url) },
    storage: { local: { get: async () => structuredClone(store), set: async v => Object.assign(store, structuredClone(v)) } },
    scripting: { executeScript: async () => assert.fail('No injection expected') } };
  return { api, store, tab, events };
}

// Reproduce the observed group picker. Clicking a SAVED row immediately removes
// that membership, whereas selecting an empty row opens the add form.
function picker({ state = '', total = 100, group = 'cuisine', lock = true, duplicate = false, note = '' } = {}) {
  const x = fixture();
  const el = (tag, cls, text = '', children = []) => Object.assign(dom({ tag, cls, text, children }), { className: cls });
  const link = el('a', 'link_folder', '', [
    el('strong', 'txt_folder', group), el('span', 'info_refer', '', [
      el('span', 'num', String(total)), el('span', lock ? 'ico_lock' : '')])]);
  link.click = () => x.clicks.push('group');
  const row = el('li', state, '', [link]);
  const groupList = el('ul', 'list_folder', '', duplicate ? [row, row] : [row]);
  const heading = el('div', 'layer_head', '', [el('strong', 'tit_interlock', '그룹 선택')]);
  const views = [el('div', 'inner_favorite_layer', '', [heading, groupList])];
  if (state === 'SAVED') {
    x.fav.className = 'fav ACTIVE';
    x.count.children.push(dom({ text: '1' }));
  }
  if (state === 'ACTIVE') {
    const field = (placeholder, value) => Object.assign(el('input', 'tf_save'), { placeholder, value });
    const submit = Object.assign(el('button', 'btn_submit', '완료'), { type: 'submit', click: () => x.clicks.push('submit') });
    views.push(el('div', 'inner_favorite_layer', '', [el('form', '', '', [
      el('strong', 'tit_interlock', '즐겨찾기 저장'), field(trial.name, trial.name),
      field('설명을 입력해 주세요.', note), el('div', 'layer_foot', '', [submit])])]));
  }
  x.document.children.push(el('div', 'FavoriteManageView', '', views));
  x.probe = action => vm.runInNewContext('(' + inspectTrial.toString() + ')(trial,action)',
    { document: x.document, location: x.location, trial: { ...trial, initialCount: 100 }, action, URL });
  return x;
}
test('Kakao picker selects a private group, submits a blank description and removes one verified membership', () => {
  const start = picker();
  assert.equal(start.probe('check-choose').initialCount, 100);
  assert.equal(start.probe('choose').clicked, 'choose');
  assert.deepEqual(start.clicks, ['group']);
  const form = picker({ state: 'ACTIVE' });
  assert.equal(form.probe('save').clicked, 'save');
  assert.deepEqual(form.clicks, ['submit']);
  const saved = picker({ state: 'SAVED', total: 101 });
  assert.equal(saved.probe('check-verify').groupCount, 101);
  assert.equal(saved.probe('check-remove').allowed, 'remove');
  assert.deepEqual(saved.clicks, []);
  assert.equal(saved.probe('remove').clicked, 'remove');
  assert.deepEqual(saved.clicks, ['group']);
  assert.equal(picker().probe('check-restore').groupCount, 100);
});
test('batch picker observation never clicks a saved folder or assumes absence in another group', () => {
  const saved = picker({ state: 'SAVED', total: 101 });
  const current = saved.probe('picker-read');
  assert.equal(current.membership, 'present');
  assert.equal(current.total, 101);
  assert.ok(saved.probe('choose').error);
  assert.deepEqual(saved.clicks, []);
  const empty = picker();
  assert.equal(empty.probe('picker-read').membership, 'absent');
  assert.equal(empty.probe('picker-read').total, 100);
  assert.deepEqual(empty.clicks, []);
  for (const options of [{ lock: false }, { duplicate: true }, { group: 'bar' }]) {
    const other = picker({ ...options, state: 'SAVED' });
    assert.ok(other.probe('picker-read').error);
    assert.deepEqual(other.clicks, []);
  }
});
test('mismatched group, counts, privacy, nonempty notes or stale badges prevent changes', () => {
  for (const opt of [{ group: 'bar' }, { total: 102 }, { duplicate: true }, { lock: false }]) {
    const saved = picker({ state: 'SAVED', total: 101, ...opt });
    assert.ok(saved.probe('remove').error);
    assert.deepEqual(saved.clicks, []);
  }
  const edited = picker({ state: 'ACTIVE', note: 'existing' });
  assert.ok(edited.probe('save').error);
  assert.deepEqual(edited.clicks, []);
  const stale = picker();
  stale.count.hidden = true;
  stale.count.children.push(dom({ text: '1' }));
  assert.ok(stale.probe('check-restore').error);
  assert.ok(stale.probe('choose').error);
  assert.deepEqual(stale.clicks, []);
});
test('no cross-tab, ordinary-agent, expired, stopped or stale trial execution', async () => {
  for (const mutate of [s => s.tab.url = 'https://example.com', s => s.tab.frozen = true,
    s => s.store['totalmap-agent-connection'].trial = null, s => s.store['kakao-cuisine-trial'].tabId++,
    s => s.store['kakao-cuisine-trial'].run = crypto.randomUUID()]) {
    const s = setup(); mutate(s); await assert.rejects(runTrial(cmd('inspect'), s.api, 42));
  }
  const { api } = setup();
  await assert.rejects(runTrial({ ...cmd('inspect'), expiresAt: Date.now() - 1 }, api, 42));
  await assert.rejects(runTrial(cmd('inspect'), api, 42, () => true));
  assert.throws(() => validateAgentCommand(cmd('delete-all')));
});

function mockMap() {
  const s = setup();
  s.documentId = 'first-document';
  s.api.tabs.reload = async id => assert.equal(id, 42);
  s.api.scripting.executeScript = async ({ target, args: [subject, action] }) => {
    assert.equal(subject.placeId, trial.placeId);
    const result = { loggedIn: true, placeId: trial.placeId };
    if (action.startsWith('check-')) {
      result.allowed = action.slice(6);
      if (action === 'check-choose') result.initialCount = 100;
      if (action === 'check-verify') result.groupCount = 101;
      if (action === 'check-restore') result.groupCount = 100;
    } else if (action !== 'inspect') {
      assert.deepEqual(target.documentIds, [s.documentId]);
      assert.equal(s.store['kakao-cuisine-trial'].phase, action + '-pending');
      s.events.push(action);
      if (s.lose === action) throw Error('Lost response');
      result.clicked = action;
    }
    return [{ frameId: 0, documentId: s.documentId, result }];
  };
  s.step = op => runTrial(cmd(op), s.api, 42);
  return s;
}
test('one-place trial protocol requires separate fresh observations for save and cleanup', async () => {
  const s = mockMap();
  await assert.rejects(s.step('remove'));
  for (const op of ['open', 'choose', 'save']) await s.step(op);
  assert.equal((await s.step('verify')).reloading, true);
  await assert.rejects(s.step('remove'));
  s.documentId = 'after-save';
  assert.equal((await s.step('verify')).phase, 'saved');
  await s.step('remove');
  assert.equal((await s.step('restore')).reloading, true);
  s.documentId = 'after-cleanup';
  assert.equal((await s.step('restore')).phase, 'restored');
  for (const op of ['open', 'save', 'remove']) await assert.rejects(s.step(op));
  assert.deepEqual(s.events, ['open', 'choose', 'save', 'remove']);
});
test('a lost save response leaves a durable checkpoint and does not allow retry or retargeting', async () => {
  const s = mockMap();
  await s.step('open');
  await s.step('choose');
  s.lose = 'save';
  await assert.rejects(s.step('save'), /Lost response/);
  assert.equal((await s.step('status')).phase, 'save-pending');
  await assert.rejects(s.step('save'));
  await assert.rejects(runTrial({ ...cmd('search'), placeId: '222', name: 'other', address: 'other' }, s.api, 42));
  assert.deepEqual(s.events, ['open', 'choose', 'save']);
});
