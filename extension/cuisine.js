import { loadCollections } from './collection-storage.js';
import { savedCuisine, selectCuisine } from './core/cuisine-pilot.js';
import { readCuisineSample } from './core/cuisine-browser.js';

const $ = id => document.getElementById(id);
const labels = { matched: '이름·주소 일치 · ID 확인', review: '표기 또는 후보 확인 필요', excluded: '국내 대조 대상에서 제외',
  search: '현재 페이지에서 미발견', 'check-id': '이름·주소 일치 · ID 미확인' };
const state = message => { $('state').textContent = message; };
const show = (parent, tag, value) => {
  const node = document.createElement(tag);
  node.textContent = value;
  parent.append(node);
};
const key = 'cuisine-preview-on-start';
const cache = 'cuisine-preview-import';
let mapId;
$('startup').checked = (await chrome.storage.local.get(key))[key] === true;
$('startup').onchange = async () => chrome.storage.local.set({ [key]: $('startup').checked });

async function preview(file) {
  $('retry').disabled = $('file').disabled = $('reset').disabled = true;
  $('results').replaceChildren();
  $('source').textContent = '';
  state('네이버 검증본 읽는 중');
  try {
    let sample = (await chrome.storage.local.get(cache))[cache];
    if (file || !sample) {
      const doc = file ? JSON.parse(await file.text()) : savedCuisine(await loadCollections());
      if (!doc) throw Error('확장에 저장된 검증본이 없습니다. 네이버 cuisine JSON을 한 번 선택하세요.');
      sample = { places: selectCuisine(doc), count: doc.count, date: doc.places[0].recheckedAt };
      if (file) await chrome.storage.local.set({ [cache]: sample });
    }
    const { places, count, date } = sample;
    $('source').textContent = '네이버 ' + count + '건 중 ' + places.length + '건 · 수집일 ' + String(date).slice(0, 10);
    state('카카오맵 MY에서 cuisine 찾는 중');
    mapId ??= (await chrome.storage.session?.get('cuisine-map-tab'))?.['cuisine-map-tab'];
    const existing = mapId === undefined ? null : await chrome.tabs.get(mapId).catch(() => null);
    if (!existing?.url?.startsWith('https://map.kakao.com/')) {
      mapId = (await chrome.tabs.create({ url: 'https://map.kakao.com/', active: false })).id;
      await chrome.storage.session?.set({ 'cuisine-map-tab': mapId });
    }
    const result = await readCuisineSample(chrome, mapId, places, state);
    state('카카오 ' + result.expectedCards + '건 중 현재 페이지 ' + result.cardCount + '건과 대조 완료');
    for (const { source, candidates, status } of result.rows) {
      const panel = document.createElement('article');
      panel.className = 'capture';
      show(panel, 'span', labels[status]);
      show(panel, 'h3', source.name);
      show(panel, 'p', '네이버 · ' + source.address);
      for (const p of candidates) show(panel, 'p', '카카오 · ' + p.name + ' · ' + p.address + (p.placeId ? ' · ID ' + p.placeId : ''));
      $('results').append(panel);
    }
  } catch (error) { state(error.message); }
  finally { $('retry').disabled = $('file').disabled = $('reset').disabled = false; }
}
$('reset').onclick = async () => {
  await chrome.storage.local.remove(cache);
  $('file').value = '';
  await preview();
};
$('file').onchange = () => preview($('file').files[0]);
$('retry').onclick = () => preview();
await preview();
