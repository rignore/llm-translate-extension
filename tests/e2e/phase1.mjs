// 1단계 검증 스크립트: e2e 빌드를 Chromium 에 로드해 옵션 페이지·연결 테스트·콘텐츠 스크립트 주입을 확인한다.
// 실행: npm run build:e2e && node tests/e2e/phase1.mjs
// 실제 API 키는 넣지 않는다. 가짜 키로 401 오류 문구가 사용자 문장으로 나오는지까지만 본다.
import { chromium } from 'playwright';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const extPath = path.resolve(here, '../../.output/chrome-mv3-e2e');
const art = (name) => path.join(here, 'artifacts', name);
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

const context = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  headless: true,
  args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
});

try {
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker');
  const extId = new URL(sw.url()).host;
  check('서비스 워커 기동', true, extId);

  // ---- 옵션 페이지 ----
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extId}/options.html`);
  await options.waitForSelector('#apikey');
  await options.screenshot({ path: art('options-initial.png'), fullPage: true });
  check('옵션 페이지 렌더', await options.locator('h1').textContent() === 'LLM Translate 설정');
  check('초기 키 상태 문구', (await options.getByText('저장된 키가 없습니다').count()) === 1);
  check('키 없으면 테스트 버튼 비활성', await options.getByRole('button', { name: '연결 테스트' }).isDisabled());

  await options.fill('#apikey', 'sk-ant-test-0000');
  await options.getByRole('button', { name: '키 저장' }).click();
  await options.waitForSelector('text=저장된 키 1개');
  check('키 저장 후 끝 4자리 표시', (await options.getByText('…0000').count()) === 1);
  check('키 입력란 비움', (await options.inputValue('#apikey')) === '');

  // 키가 storage 에 있고, 옵션 페이지 DOM 어디에도 원문이 없는지
  const stored = await sw.evaluate(() => chrome.storage.local.get('secrets'));
  check('키가 storage.local secrets 에 저장', stored.secrets?.['anthropic-default']?.apiKeys?.[0] === 'sk-ant-test-0000');
  check('옵션 페이지 DOM 에 키 원문 없음', !(await options.content()).includes('sk-ant-test-0000'));

  await options.getByRole('button', { name: '연결 테스트' }).click();
  const result = options.locator('.result');
  await result.waitFor({ timeout: 30000 });
  const resultText = (await result.textContent()).trim();
  await options.screenshot({ path: art('options-test-result.png'), fullPage: true });
  check('연결 테스트가 401 을 사용자 문장으로 표시', resultText.includes('API 키가 올바르지 않습니다(401)'), resultText);

  await options.getByRole('button', { name: '모델 목록 불러오기' }).click();
  await options.waitForSelector('text=API 키가 올바르지 않습니다', { timeout: 30000 });
  check('모델 목록도 401 문구', true);

  await options.selectOption('#target', 'ja');
  await options.waitForTimeout(200);
  const settings = await sw.evaluate(() => chrome.storage.local.get('settings'));
  check('대상 언어 변경이 storage 에 반영', settings.settings?.targetLang === 'ja');
  await options.selectOption('#target', 'ko');

  // ---- 콘텐츠 스크립트 주입 + 포트 통신 ----
  const page = await context.newPage();
  const logs = [];
  page.on('console', (m) => logs.push(m.text()));
  await page.goto('https://example.com/');
  const tabId = await sw.evaluate(async () => {
    const [t] = await chrome.tabs.query({ url: 'https://example.com/' });
    return t.id;
  });
  const inject = await options.evaluate((tabId) => chrome.runtime.sendMessage({ type: 'page.inject', tabId }), tabId);
  check('page.inject 응답', inject?.ok === true && inject?.data?.ok === true, JSON.stringify(inject));
  await page.waitForTimeout(500);
  const status = await options.evaluate((tabId) => chrome.tabs.sendMessage(tabId, { type: 'page.status' }), tabId);
  check('콘텐츠 스크립트가 상태 명령에 응답', status && status.active === false && status.mode === 'bilingual', JSON.stringify(status));
  const again = await options.evaluate((tabId) => chrome.runtime.sendMessage({ type: 'page.inject', tabId }), tabId);
  check('재주입 시 already-connected', again?.data?.message === 'already-connected');

  // ---- 팝업 ----
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extId}/popup.html`);
  // 탭으로 연 팝업은 자기 자신(chrome-extension://)에 주입을 시도해 접근 불가 안내가 뜬다. 메타 표시만 확인한다.
  await popup.waitForSelector('.meta');
  await popup.screenshot({ path: art('popup.png') });
  check('팝업에 제공자·모델 표시', (await popup.locator('.meta').textContent()).includes('claude-opus-5-5'));
} finally {
  await context.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 통과`);
process.exit(failed.length ? 1 : 0);
