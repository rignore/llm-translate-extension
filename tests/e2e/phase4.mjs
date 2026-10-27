// 4단계 검증: 옵션 UI 로 OpenAI 호환 제공자를 추가·설정하고 그 제공자로 페이지를 번역한다.
// 실행: npm run build:e2e && node tests/e2e/phase4.mjs
import { chromium } from 'playwright';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMock } from './mock-anthropic.mjs';
import { startOpenAIMock } from './mock-openai.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const extPath = path.resolve(here, '../../.output/chrome-mv3-e2e');
const art = (name) => path.join(here, 'artifacts', name);
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

const pages = await startMock(); // 샘플 페이지 제공용
const oa = await startOpenAIMock({ rejectJsonSchema: true });
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  headless: true,
  args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
});

try {
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker');
  const extId = new URL(sw.url()).host;

  // ---- 옵션 UI 로 제공자 추가 ----
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extId}/options.html`);
  await options.waitForSelector('.providers');
  check('기본 제공자 1개로 시작', (await options.locator('.providers li').count()) === 1);
  await options.selectOption('select[aria-label="추가할 제공자"]', 'openai');
  await options.getByRole('button', { name: '제공자 추가' }).click();
  await options.waitForSelector('h2:has-text("편집: OpenAI")');
  check('OpenAI 프리셋 추가 → 편집 화면', (await options.locator('.providers li').count()) === 2);
  check('프리셋 base URL 이 채워짐', (await options.inputValue('#baseurl')) === 'https://api.openai.com/v1');

  await options.fill('#baseurl', oa.url);
  await options.getByRole('button', { name: '주소 저장·권한 요청' }).click();
  await options.waitForSelector('text=접근 권한 있음');
  check('주소 저장 뒤 호스트 권한 확인 문구(e2e 빌드는 <all_urls> 보유)', true);

  // 잘못된 키 → 401 문구
  await options.fill('#apikey', 'sk-wrong');
  await options.getByRole('button', { name: '키 저장' }).click();
  await options.waitForSelector('text=저장된 키 1개');
  await options.getByRole('button', { name: '모델 목록 불러오기' }).click();
  await options.waitForSelector('.hint.warn, select#model', { timeout: 15000 });
  const warn = (await options.locator('.hint.warn').count()) ? await options.locator('.hint.warn').textContent() : '(경고 없음)';
  check('잘못된 키는 401 문구', warn.includes('API 키가 올바르지 않습니다'), warn.trim());

  // 올바른 키 → 모델 목록 → 연결 테스트
  await options.fill('#apikey', 'sk-openai-test');
  await options.getByRole('button', { name: '키 저장' }).click();
  await options.waitForSelector('text=…test');
  await options.getByRole('button', { name: '모델 목록 불러오기' }).click();
  await options.waitForSelector('select#model', { timeout: 15000 });
  const opts = await options.locator('select#model option').allTextContents();
  check('모델 목록이 드롭다운에 채워짐', opts.includes('mock-small') && opts.includes('mock-large'), opts.join(','));
  await options.selectOption('select#model', 'mock-large');
  await options.getByRole('button', { name: '연결 테스트' }).click();
  await options.waitForSelector('.result.ok', { timeout: 15000 });
  const rt = await options.locator('.result').textContent();
  check('연결 테스트 성공', rt.includes('성공') && rt.includes('안녕, 세계'), rt.trim());
  check('연결 테스트 요청에 Bearer 키·모델', oa.calls.at(-1)?.headers.authorization === 'Bearer sk-openai-test' && oa.calls.at(-1)?.body.model === 'mock-large');

  // 번역에 사용 제공자로 지정
  await options.locator('.providers li').nth(1).locator('input[type=radio]').check();
  await options.waitForTimeout(300);
  const active = await sw.evaluate(async () => (await chrome.storage.local.get('settings')).settings.activeProviderId);
  check('활성 제공자가 openai 로 바뀜', active === 'openai', active);
  await options.screenshot({ path: art('phase4-options-providers.png'), fullPage: true });

  // 키는 DOM 어디에도 없어야 한다
  check('옵션 DOM 에 키 원문 없음', !(await options.content()).includes('sk-openai-test'));

  // ---- 팝업: 제공자 빠른 전환 셀렉트가 보인다 ----
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extId}/popup.html`);
  await popup.waitForSelector('select.provider');
  check('팝업에 제공자 선택이 뜸(제공자 2개)', (await popup.locator('select.provider option').count()) === 2);
  await popup.close();

  // ---- OpenAI 호환 제공자로 페이지 번역 ----
  const url = `${pages.url}/fixtures/article.html`;
  const page = await context.newPage();
  await page.goto(url);
  const tabId = await sw.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, url);
  await options.evaluate((tabId) => chrome.runtime.sendMessage({ type: 'page.inject', tabId }), tabId);
  const cmd = (c) => options.evaluate(({ tabId, c }) => chrome.tabs.sendMessage(tabId, c), { tabId, c });
  const before = oa.calls.length;
  await cmd({ type: 'page.translate', scope: 'main' });
  await page.waitForFunction(() => document.querySelectorAll('[data-llmt-role="translation"]').length >= 9, null, { timeout: 20000 });
  await page.waitForTimeout(500);
  const p1 = await page.locator('#p1 + [data-llmt-role="translation"]').innerHTML();
  check('OpenAI 호환 제공자로 번역·태그 복원', p1.startsWith('[OA] ') && p1.includes('<a href="/rnn">recurrent networks</a>'), p1);
  const batchCalls = oa.calls.slice(before);
  const modes = batchCalls.map((c) => c.body.response_format?.type ?? 'none');
  check('json_schema 거부 뒤 json_object 로 내려 성공', modes[0] === 'json_schema' && modes[1] === 'json_object' && modes.slice(1).every((m) => m === 'json_object'), modes.join(' > '));
  check('Anthropic 모의 서버는 호출되지 않음', pages.calls.length === 0);
  const st = await cmd({ type: 'page.status' });
  check('실패 0', st.failed === 0, JSON.stringify(st));
  await page.screenshot({ path: art('phase4-openai-translated.png') });

  // ---- 제공자 삭제 ----
  await options.getByRole('button', { name: '이 제공자 삭제' }).click();
  await options.waitForSelector('h2:has-text("편집: Anthropic")');
  const after = await sw.evaluate(async () => {
    const { settings, secrets } = await chrome.storage.local.get(['settings', 'secrets']);
    return { n: settings.providers.length, active: settings.activeProviderId, keys: secrets?.openai?.apiKeys ?? [] };
  });
  check('삭제 뒤 제공자 1개·활성은 Anthropic·키도 삭제', after.n === 1 && after.active === 'anthropic-default' && after.keys.length === 0, JSON.stringify(after));
} catch (e) {
  console.error(e);
  results.push({ name: '예외 없이 완료', ok: false });
} finally {
  await context.close();
  await pages.close();
  await oa.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 통과`);
process.exit(failed.length ? 1 : 0);
