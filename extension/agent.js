import { AGENT_URL, executeAgentCommand, waitForAgentCommand, connectAgentSession } from './core/local-agent.js';
const $ = selector => document.querySelector(selector);
let stopped = false, session, activeCommand = null;
const config = (await chrome.storage.local.get('totalmap-agent-connection'))['totalmap-agent-connection'];
const tabId = Number(new URLSearchParams(location.search).get('tab') ?? config?.tabId);
const provider = config?.provider ?? 'naver';
if (config?.trial) document.title = 'Totalmap · 카카오 1건 저장·복구 시험';
$('#title').textContent = config?.trial ? '카카오 1건 저장·복구 시험' : provider === 'kakao' ? '카카오 목록 읽기 연결' : '네이버 목록 추출 연결';
$('#description').textContent = config?.trial ? '시험 전용 탭에서 미저장 장소 한 곳만 cuisine에 추가하고 다시 해제합니다. 작업 중 지도 탭과 연결 화면을 유지하세요.' : provider === 'kakao' ?
  '현재 카카오 저장 목록의 이름·주소, 페이지 전환과 장소 상세 연결을 확인합니다. 전체 추출·검증은 아직 개발 중입니다. 지도 저장·삭제·메모 변경은 수행하지 않습니다.' :
  '연결된 네이버 지도 탭에서 목록 탐색, 장소명순 설정, 전체 수집과 검증을 실행합니다. 지도 저장·삭제·메모 변경은 수행하지 않습니다.';
if (config?.sync) {
  document.title = 'Totalmap · cuisine 5곳 자동 동기화 시험';
  $('#title').textContent = 'cuisine 5곳 자동 동기화 시험';
  $('#description').textContent = '네이버 검증본 → 비공개 카카오 cuisine · 최대 1곳 추가 후 재조회합니다. 저장은 유지하며 기존 장소와 메모는 변경하지 않습니다.';
  document.querySelector('.notice span').textContent = '시험이 끝날 때까지 전용 지도 탭과 이 화면을 열어 두세요. 다른 창은 사용해도 됩니다.';
}
$('#connect-transit').hidden = provider !== 'naver';
$('#transit-description').hidden = provider !== 'naver';
$('#connect-transit').addEventListener('click', async event => {
  try {
    if (!await chrome.permissions.request({ origins: ['https://pt.map.naver.com/*'] })) throw Error('역 상세 읽기 권한을 허용하지 않았습니다.');
    event.target.disabled = true; event.target.textContent = '역 상세 읽기 연결됨';
    $('#status').textContent = '역 상세 읽기 권한을 확인했습니다. 진단·수집 명령을 기다립니다.';
  } catch (error) { $('#status').textContent = `역 상세 연결 실패: ${error.message}`; }
});
if (provider === 'naver' && await chrome.permissions.contains({ origins: ['https://pt.map.naver.com/*'] })) {
  $('#connect-transit').disabled = true; $('#connect-transit').textContent = '역 상세 읽기 연결됨';
}
const request = async (path, body, timeout = 30000) => {
  const response = await fetch(AGENT_URL + path, { method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...(session ? { Authorization: `Bearer ${session}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeout) });
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw Object.assign(Error(`로컬 연결 오류 (${response.status}, ${path}): ${payload?.error || '응답을 확인하지 못했습니다.'}`), { status: response.status });
  return payload;
};
$('#stop').addEventListener('click', async () => {
  stopped = true; await chrome.storage.local.set({ 'totalmap-agent-connection': { enabled: false, tabId, provider } });
  $('#status').textContent = '현재 항목을 마친 뒤 중단합니다. 기록은 보존됩니다.';
});
try {
  if (!Number.isInteger(tabId) || tabId < 0 || tabId !== config?.tabId || !config?.enabled) throw Error('지도 팝업의 로컬 추출 연결에서 시작해야 합니다.');
  if (!navigator.locks) throw Error('중복 연결 방지 기능이 없습니다.');
  await navigator.locks.request('totalmap-local-agent', { ifAvailable: true }, async lock => {
    if (!lock) throw Error('다른 로컬 연결 화면이 이미 실행 중입니다.');
    const attached = await connectAgentSession(chrome, tabId, {
      provider,
      request: data => request('/attach', config.sync ? { ...data, sync: config.sync } : data), shouldStop: () => stopped,
      wait: milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)),
      onWaiting: error => { $('#state').textContent = '서버 초기 연결 대기';
        $('#status').textContent = `${error.message} · 원래 지도 탭을 확인하며 서버가 켜지기를 기다립니다.`; },
    });
    if (!attached) { $('#state').textContent = '연결 중지됨'; return; }
    ({ session } = attached);
    $('#state').textContent = '로컬 작업기에 연결됨';
    $('#status').textContent = config.trial ? '카카오 1건 시험 대기 · 아직 새 작업을 시작하지 않았습니다.' :
      '목록 탐색·수집·검증 명령을 기다립니다.';
    if (config.sync) $('#status').textContent = '자동 동기화 시험 대기 · 추가 최대 1건';
    while (!stopped) {
      const { command } = await waitForAgentCommand({ request: () => request('/next'), shouldStop: () => stopped,
        wait: milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)),
        onWaiting: error => { $('#state').textContent = '서버 재연결 대기'; $('#status').textContent = `${error.message} · 명령을 실행하지 않고 서버 복구를 기다립니다.`; } });
      $('#state').textContent = '로컬 작업기에 연결됨';
      if (!command || stopped) continue;
      activeCommand = command;
      $('#status').textContent = `작업 중: ${command.action}`;
      await request('/report', { commandId: command.id, type: 'started' });
      try {
        if (config.sync && !['cuisine-sync', 'reload'].includes(command.action)) throw Error('동기화 시험 전용 연결입니다.');
        if (!config.sync && command.action === 'cuisine-sync') throw Error('동기화 시험 연결을 사용하세요.');
        if (config.trial && !['kakao-trial', 'reload'].includes(command.action)) throw Error('시험 전용 연결입니다.');
        if (!config.trial && command.action === 'kakao-trial') throw Error('시험 전용 연결을 사용하세요.');
        const result = await executeAgentCommand(command, chrome, tabId, async data => {
          $('#progress').textContent = `${data.list?.name ?? '목록 확인'} · ${data.count ?? 0}/${data.list?.expectedCount ?? '?'}개 · ${data.status ?? ''}`;
          await request('/report', { commandId: command.id, ...data });
        }, () => stopped);
        await request('/report', { commandId: command.id, type: 'completed', result }, 60000);
        $('#status').textContent = config.trial && result.phase ?
          '카카오 1건 시험 · ' + ({ ready: '준비', opened: '즐겨찾기 화면 열기 요청', selected: '그룹 선택 요청',
            'save-pending': '저장 결과 확인 필요', saved: '저장 재확인 완료', 'remove-pending': '해제 결과 확인 필요',
            restored: '해제 재확인 완료' }[result.phase] ?? result.phase) :
          `작업 완료: ${command.action}`;
        if (result?.reload) { chrome.runtime.reload(); return; }
        if (config.sync) {
          const { added, existing, review } = result;
          $('#status').textContent = `검증 완료 · 추가 ${added} · 기존 ${existing} · 보류 ${review}`;
          if (result.pass === 2) {
            const key = 'totalmap-agent-connection';
            if ((await chrome.storage.local.get(key))[key]?.sync === config.sync)
              await chrome.storage.local.set({ [key]: { ...config, enabled: false } });
            stopped = true;
          }
        }
        if (config.trial && result.phase === 'restored') {
          const key = 'totalmap-agent-connection';
          const latest = (await chrome.storage.local.get(key))[key];
          if (latest?.trial === config.trial) await chrome.storage.local.set({ [key]: { ...latest, enabled: false } });
          stopped = true;
        }
      } catch (error) {
        await request('/report', { commandId: command.id, type: 'failed', error: error.message, jobId: error.jobId ?? null });
        $('#status').textContent = `추출 중단: ${error.message} · 원인 수정/재시작 명령을 기다립니다.`;
      }
      activeCommand = null;
    }
    $('#state').textContent = '연결 중지됨';
  });
} catch (error) { $('#state').textContent = '연결 오류'; $('#status').textContent = error.message;
  if (session && activeCommand) { try { await request('/report', { commandId: activeCommand.id, type: 'failed', error: error.message }); } catch {} } }
