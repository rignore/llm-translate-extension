// 2단계 검증: 모의 Anthropic 서버를 띄우고, 샘플 기사 페이지를 번역해 병기 삽입·태그 보존·제외 규칙·
// 번역문만 모드·원문 복구·동적 콘텐츠·검증 실패 재요청을 확인한다.
// 실행: npm run build:e2e && node tests/e2e/phase2.mjs
import { chromium } from 'playwright';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMock } from './mock-anthropic.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const extPath = path.resolve(here, '../../.output/chrome-mv3-e2e');
const art = (name) => path.join(here, 'artifacts', name);
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

// 'b?' id 는 실행마다 달라지므로 태그를 떨어뜨릴 문단은 서버가 텍스트로 판별한다.
const mock = await startMock();
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  headless: true,
  args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
});

try {
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker');
  const extId = new URL(sw.url()).host;

  // 설정: 가짜 키 + 모의 서버 주소
  await sw.evaluate(async (baseUrl) => {
    const { settings } = await chrome.storage.local.get('settings');
    const s = settings ?? {};
    s.providers = [{ id: 'anthropic-default', kind: 'anthropic', name: 'Anthropic', model: 'claude-opus-5-5', baseUrl }];
    s.activeProviderId = 'anthropic-default';
    s.targetLang = 'ko';
    s.batchMaxItems = 4; // 배치가 여러 개 생기게
    s.eagerTranslate = false; // 이 단계는 화면 근처부터 번역하는 동작을 전제로 한다
    await chrome.storage.local.set({ settings: s, secrets: { 'anthropic-default': { apiKeys: ['sk-ant-test-0000'] } } });
  }, mock.url);

  const page = await context.newPage();
  await page.goto(`${mock.url}/fixtures/article.html`);
  const tabId = await sw.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, `${mock.url}/fixtures/article.html`);
  const helper = await context.newPage();
  await helper.goto(`chrome-extension://${extId}/options.html`);
  const inject = await helper.evaluate((tabId) => chrome.runtime.sendMessage({ type: 'page.inject', tabId }), tabId);
  check('콘텐츠 스크립트 주입', inject?.ok === true);
  const cmd = (c) => helper.evaluate(({ tabId, c }) => chrome.tabs.sendMessage(tabId, c), { tabId, c });

  // ---- 본문 번역 ----
  await cmd({ type: 'page.translate', scope: 'main' });
  await page.waitForFunction(() => {
    const t = document.querySelectorAll('[data-llmt-role="translation"]').length;
    return t >= 9;
  }, null, { timeout: 20000 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: art('phase2-bilingual.png'), fullPage: false });

  const tr = (sel) => page.locator(`[data-llmt-for="${sel}"]`);
  const idOf = (sel) => page.locator(sel).getAttribute('data-llmt-id');

  const p1 = await page.locator(`[data-llmt-for="${await idOf('#p1')}"]`).innerHTML();
  check('문단 번역이 원문 아래에 삽입', p1.startsWith('[KO] '), p1);
  check('링크 href 보존·강조 태그 복원', p1.includes('<a href="/rnn">recurrent networks</a>') && p1.includes('<em>encoder</em>'));
  const p2 = await page.locator(`[data-llmt-for="${await idOf('#p2')}"]`).innerHTML();
  check('code 요소 원본 그대로·중첩 링크 복원', p2.includes('<code>pip install torch</code>') && p2.includes('<a href="/docs"><strong>official docs</strong></a>'), p2);
  check('번역 노드는 같은 태그·class 를 쓴다', (await page.locator(`p[data-llmt-for="${await idOf('#p1')}"]`).count()) === 1);
  check('한국어 문단은 건너뜀', (await idOf('#ko')) === null);
  check('숨긴 문단은 건너뜀', (await idOf('#hidden')) === null);
  check('pre/code 블록은 건너뜀', (await page.locator('pre [data-llmt-id]').count()) === 0 && (await page.locator('pre').getAttribute('data-llmt-id')) === null);
  check('nav·footer 는 본문 범위에서 제외', (await page.locator('nav [data-llmt-id], footer [data-llmt-id]').count()) === 0);
  const li2wrap = await page.locator('#li2 > span[data-llmt-wrap]').count();
  check('블록 자식과 섞인 li 텍스트는 span 으로 감싸 번역', li2wrap === 1 && (await page.locator('#li2 > span[data-llmt-role="translation"]').count()) === 1);
  check('중첩 li 도 번역', (await page.locator(`#li3 [data-llmt-role="translation"]`).count()) === 1);
  check('표 셀은 안쪽에 번역 삽입', (await page.locator('#td1 > div[data-llmt-role="translation"]').count()) === 1 && (await page.locator('#td1 > span[data-llmt-role="original"]').count()) === 1);
  check('숫자만 있는 셀은 건너뜀', (await page.locator('td:nth-child(2)[data-llmt-id]').count()) === 0);

  // ---- 지연 번역: 화면 밖 문단은 스크롤 전까지 요청되지 않는다 ----
  const farBefore = await page.locator('#far + [data-llmt-role="translation"]').count();
  check('화면 밖 문단은 아직 번역 안 됨', farBefore === 0);
  await page.locator('#far').scrollIntoViewIfNeeded();
  await page.waitForSelector('#far + [data-llmt-role="translation"]', { timeout: 10000 });
  check('스크롤하면 번역됨', true);

  // ---- 프롬프트·요청 형태 ----
  const first = mock.calls[0]?.body;
  check('시스템 프롬프트에 대상 언어·페이지 제목', JSON.stringify(first?.system ?? '').includes('Korean') && JSON.stringify(first?.system ?? '').includes('Fixture Article'));
  check('구조화 출력·fallbacks·프롬프트 캐시 지정', first?.output_config?.format?.type === 'json_schema' && first?.fallbacks === 'default' && first?.system?.[0]?.cache_control?.type === 'ephemeral');
  check('배치가 최대 4문단으로 묶임', mock.calls.every((c) => JSON.parse(c.body.messages[0].content).items.length <= 4) && mock.calls.length >= 3, `${mock.calls.length} 요청`);

  // ---- 번역문만 모드 / 병기 ----
  await cmd({ type: 'page.setMode', mode: 'translation-only' });
  check('번역문만 모드에서 원문 숨김', (await page.locator('#p1').evaluate((el) => getComputedStyle(el).display)) === 'none'
    && (await page.locator('#td1 > span[data-llmt-role="original"]').evaluate((el) => getComputedStyle(el).display)) === 'none');
  await page.screenshot({ path: art('phase2-translation-only.png') });
  await cmd({ type: 'page.setMode', mode: 'bilingual' });
  check('병기로 되돌리면 원문 표시', (await page.locator('#p1').evaluate((el) => getComputedStyle(el).display)) !== 'none');

  // ---- 동적 콘텐츠 ----
  await page.evaluate(() => {
    const p = document.createElement('p');
    p.id = 'dyn';
    p.textContent = 'Dynamically inserted paragraph.';
    document.querySelector('article').prepend(p);
  });
  await page.waitForTimeout(300);
  check('추가된 문단이 스캔되어 id 가 붙음', (await page.locator('#dyn').getAttribute('data-llmt-id')) !== null);
  await page.locator('#dyn').scrollIntoViewIfNeeded(); // 화면 밖이면 지연 번역 대상
  await page.waitForSelector('#dyn + [data-llmt-role="translation"]', { timeout: 10000 });
  check('나중에 추가된 문단도 번역', true);

  // ---- 상태 ----
  const status = await cmd({ type: 'page.status' });
  check('상태: 실패 0·전부 완료', status.active && status.failed === 0 && status.done === status.total && status.total >= 12, JSON.stringify(status));

  // ---- 원문 복구 ----
  await cmd({ type: 'page.restore' });
  check('원문 보기: 번역·id·wrap·original 모두 제거',
    (await page.locator('[data-llmt-role], [data-llmt-id], [data-llmt-wrap], [data-llmt-hidden]').count()) === 0);
  check('원문 복구 후 li2 텍스트 원상', (await page.locator('#li2').evaluate((el) => el.firstChild.textContent.trim())) === 'Second item with children');

  await context.close();
  await mock.close();

  // ---- 검증 실패 → 단건 재요청 → (성공 | 최종 실패 표시) ----
  // p1('recurrent'): 여러 문단을 묶어 보낼 때만 태그가 깨진다 → 혼자 다시 보내면 성공해야 한다.
  // p2('pip install'): 항상 태그가 깨진다 → 두 번째 실패 뒤 「번역 실패 · 다시 시도」 표시.
  const mock2 = await startMock({
    dropTagsWhen: (it, n) => (it.text.includes('recurrent') && n > 1) || it.text.includes('official docs'),
  });
  const ctx2 = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
  });
  let [sw2] = ctx2.serviceWorkers();
  if (!sw2) sw2 = await ctx2.waitForEvent('serviceworker');
  await sw2.evaluate(async (baseUrl) => {
    const { settings } = await chrome.storage.local.get('settings');
    const s = settings ?? {};
    s.providers = [{ id: 'anthropic-default', kind: 'anthropic', name: 'Anthropic', model: 'claude-opus-5-5', baseUrl }];
    s.activeProviderId = 'anthropic-default';
    s.eagerTranslate = false; // 이 단계는 화면 근처부터 번역하는 동작을 전제로 한다
    await chrome.storage.local.set({ settings: s, secrets: { 'anthropic-default': { apiKeys: ['k'] } } });
  }, mock2.url);
  const page2 = await ctx2.newPage();
  await page2.goto(`${mock2.url}/fixtures/article.html`);
  const tab2 = await sw2.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, `${mock2.url}/fixtures/article.html`);
  const helper2 = await ctx2.newPage();
  await helper2.goto(`chrome-extension://${new URL(sw2.url()).host}/options.html`);
  await helper2.evaluate((tabId) => chrome.runtime.sendMessage({ type: 'page.inject', tabId }), tab2);
  const cmd2 = (c) => helper2.evaluate(({ tabId, c }) => chrome.tabs.sendMessage(tabId, c), { tabId: tab2, c });
  await cmd2({ type: 'page.translate', scope: 'main' });
  await page2.waitForSelector('[data-llmt-role="failed"]', { timeout: 20000 });
  await page2.waitForTimeout(500);
  const p1id2 = await page2.locator('#p1').getAttribute('data-llmt-id');
  const p2id2 = await page2.locator('#p2').getAttribute('data-llmt-id');
  const single = (id) => mock2.calls.filter((c) => { const items = JSON.parse(c.body.messages[0].content).items; return items.length === 1 && items[0].id === id; }).length;
  check('태그 깨진 문단은 혼자 다시 요청됨', single(p1id2) === 1 && single(p2id2) === 1, `p1 단건 ${single(p1id2)}, p2 단건 ${single(p2id2)}`);
  check('재요청으로 성공한 p1 은 번역 표시', (await page2.locator(`[data-llmt-role="translation"][data-llmt-for="${p1id2}"]`).count()) === 1);
  const failedMarker = page2.locator(`[data-llmt-role="failed"][data-llmt-for="${p2id2}"]`);
  check('두 번 실패한 p2 는 실패 표시', (await failedMarker.count()) === 1 && (await failedMarker.textContent()).includes('다시 시도'));
  const st2 = await cmd2({ type: 'page.status' });
  check('상태에 실패 1 반영', st2.failed === 1, JSON.stringify(st2));
  await page2.screenshot({ path: art('phase2-failed-marker.png') });
  await ctx2.close();
  await mock2.close();
} catch (e) {
  console.error(e);
  results.push({ name: '예외 없이 완료', ok: false });
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 통과`);
process.exit(failed.length ? 1 : 0);
