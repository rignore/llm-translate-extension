// 11단계 검증: 사이트 구조 호환. 본문이 display: contents 래퍼 안에 있어도 번역한다(claude.com 글 페이지 구조).
// 실행: npm run build:e2e && node tests/e2e/phase11.mjs
import { chromium } from 'playwright';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMock } from './mock-anthropic.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const extPath = path.resolve(here, '../../.output/chrome-mv3-e2e');
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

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
  await sw.evaluate(async (baseUrl) => {
    const { settings } = await chrome.storage.local.get('settings');
    const s = settings ?? {};
    s.providers = [{ id: 'p1', kind: 'anthropic', name: 'Mock', model: 'claude-opus-5-5', baseUrl }];
    s.activeProviderId = 'p1';
    s.targetLang = 'ko';
    s.cacheMode = 'off';
    s.eagerTranslate = false; // 이 단계는 화면 근처부터 번역하는 동작을 전제로 한다
    await chrome.storage.local.set({ settings: s, secrets: { p1: { apiKeys: ['sk-ant-test-0000'] } } });
  }, mock.url);

  const url = `${mock.url}/fixtures/contents.html`;
  const page = await context.newPage();
  await page.goto(url);
  const wrapperInvisible = await page.evaluate(() => !document.querySelector('[style*="contents"]').checkVisibility());
  check('크롬은 display: contents 래퍼를 checkVisibility=false 로 본다(전제)', wrapperInvisible);
  const tabId = await sw.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, url);
  const helper = await context.newPage();
  await helper.goto(`chrome-extension://${extId}/options.html`);
  await helper.evaluate((tabId) => chrome.runtime.sendMessage({ type: 'page.inject', tabId }), tabId);
  await helper.evaluate((tabId) => chrome.tabs.sendMessage(tabId, { type: 'page.translate', scope: 'main' }), tabId);
  await page.waitForFunction(() => document.querySelectorAll('[data-llmt-role="translation"]').length >= 6, null, { timeout: 20000 });
  for (const id of ['c1', 'c2']) {
    const t = await page.locator(`#${id} + [data-llmt-role="translation"]`).textContent();
    check(`래퍼 안 문단 ${id} 번역`, t.startsWith('[KO] '), t);
  }
  check('래퍼 안 리스트 항목 번역', (await page.locator('#c3 [data-llmt-role="translation"], #c3 + [data-llmt-role="translation"]').count()) === 1);
  const lead = await page.locator('#lead + [data-llmt-role="translation"]').textContent();
  check('글 안 header 의 제목·요약 번역', (await page.locator('#title + [data-llmt-role="translation"]').count()) === 1 && lead.startsWith('[KO] This article'), lead);
  check('사이트 머리말은 보내지 않음', !mock.calls.some((c) => JSON.stringify(c.body).includes('Site banner')));
  check('display: none 문단은 보내지 않음', !mock.calls.some((c) => JSON.stringify(c.body).includes('must not be sent')));
} catch (e) {
  console.error(e);
  check('예외 없이 완료', false, String(e));
} finally {
  await context.close();
  await mock.close();
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 통과`);
process.exit(failed.length ? 1 : 0);
