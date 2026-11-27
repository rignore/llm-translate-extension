// 10단계 검증: 긴 페이지 속도. 제공자별 동시 요청 수(브리지 프리셋 6)와 「페이지 전체를 바로 번역」 옵션을 확인한다.
// 모의 서버가 응답을 0.8초 늦추고, 동시에 처리 중이던 요청 수의 최댓값을 센다.
// 실행: npm run build:e2e && node tests/e2e/phase10.mjs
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

const mock = await startMock({ delayMs: 800 });
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  headless: true,
  viewport: { width: 1200, height: 600 },
  args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
});

const configure = (sw, { eager, provider }) =>
  sw.evaluate(async ({ baseUrl, eager, provider }) => {
    const { settings } = await chrome.storage.local.get('settings');
    const s = settings ?? {};
    s.providers = [{ id: 'p1', kind: 'anthropic', name: 'Mock', model: 'claude-opus-5-5', baseUrl, ...provider }];
    s.activeProviderId = 'p1';
    s.targetLang = 'ko';
    s.cacheMode = 'off';
    s.batchMaxItems = 2; // 60문단 → 배치 30개
    s.requestsPerSecond = 20;
    s.concurrency = 4;
    s.eagerTranslate = eager;
    await chrome.storage.local.set({ settings: s, secrets: { p1: { apiKeys: ['sk-ant-test-0000'] } } });
  }, { baseUrl: mock.url, eager, provider });

const requestedIds = () => {
  const ids = new Set();
  for (const c of mock.calls) {
    try {
      for (const it of JSON.parse(c.body.messages[0].content).items ?? []) ids.add(it.text.match(/number (\d+)/)?.[1]);
    } catch {
      // 번역 요청이 아님
    }
  }
  ids.delete(undefined);
  return ids;
};
const reset = () => {
  mock.calls.length = 0;
  mock.stats.maxInFlight = 0;
};

let sw;
let extId;
async function translateLong() {
  const url = `${mock.url}/fixtures/long.html`;
  const page = await context.newPage();
  await page.goto(url);
  const tabId = await sw.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, url);
  const helper = await context.newPage();
  await helper.goto(`chrome-extension://${extId}/options.html`);
  await helper.evaluate((tabId) => chrome.runtime.sendMessage({ type: 'page.inject', tabId }), tabId);
  await helper.evaluate((tabId) => chrome.tabs.sendMessage(tabId, { type: 'page.translate', scope: 'main' }), tabId);
  await helper.close();
  return page;
}
const translatedCount = (page) => page.locator('[data-llmt-role="translation"]').count();

try {
  [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker');
  extId = new URL(sw.url()).host;

  // ---- 기본: 화면 근처만, 동시 4 ----
  await configure(sw, { eager: false, provider: { presetId: 'anthropic' } });
  reset();
  let page = await translateLong();
  await page.waitForTimeout(3500);
  const lazy = requestedIds().size;
  check('옵션을 끄면 화면 근처 문단만 요청(지연 번역)', lazy > 0 && lazy < 40, `${lazy}/60문단 요청`);
  check('일반 제공자는 동시 4개까지', mock.stats.maxInFlight === 4, `최대 동시 ${mock.stats.maxInFlight}`);
  await page.close();

  // ---- 전체 바로 번역 + 브리지 프리셋(동시 6) ----
  await configure(sw, { eager: true, provider: { presetId: 'claude-code-bridge' } });
  reset();
  const t0 = Date.now();
  page = await translateLong();
  await page.waitForFunction(() => document.querySelectorAll('[data-llmt-role="translation"]').length >= 61, null, { timeout: 30000 });
  const eagerSec = (Date.now() - t0) / 1000;
  check('「페이지 전체를 바로 번역」은 스크롤 없이 60문단+제목을 모두 번역', (await translatedCount(page)) === 61, `${eagerSec.toFixed(1)}초`);
  check('브리지 프리셋은 동시 6개로 보냄', mock.stats.maxInFlight === 6, `최대 동시 ${mock.stats.maxInFlight}`);
  const first = await page.locator('#q1 + [data-llmt-role="translation"]').textContent();
  check('번역 순서·내용 정상', first.startsWith('[KO] Long page paragraph number 1 '), first);
  await page.close();

  // ---- 제공자 설정이 프리셋보다 우선 ----
  await configure(sw, { eager: true, provider: { presetId: 'claude-code-bridge', concurrency: 2 } });
  reset();
  page = await translateLong();
  await page.waitForFunction(() => document.querySelectorAll('[data-llmt-role="translation"]').length >= 61, null, { timeout: 40000 });
  check('제공자 편집의 동시 요청 수(2)가 프리셋(6)보다 우선', mock.stats.maxInFlight === 2, `최대 동시 ${mock.stats.maxInFlight}`);
  await page.close();

  // ---- PDF: 전체 바로 번역이면 화면 밖 쪽도 바로 ----
  await configure(sw, { eager: true, provider: { presetId: 'claude-code-bridge' } });
  reset();
  const viewer = await context.newPage();
  await viewer.goto(`chrome-extension://${extId}/pdf.html?file=${encodeURIComponent(`${mock.url}/fixtures/paper.pdf`)}`);
  await viewer.waitForFunction(() => document.querySelector('.page[data-page="2"] .para .text')?.textContent.startsWith('[KO]'), null, { timeout: 30000 });
  const scrolled = await viewer.evaluate(() => window.scrollY);
  check('PDF: 스크롤하지 않아도 3쪽까지 번역', scrolled === 0 && (await viewer.locator('#status').textContent()).includes('3/3쪽 읽음'));
  await viewer.close();

  // ---- 옵션 화면 ----
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extId}/options.html`);
  await options.waitForSelector('.providers');
  await options.getByLabel('페이지 전체를 바로 번역').uncheck();
  await options.waitForTimeout(300);
  const saved = await sw.evaluate(async () => (await chrome.storage.local.get('settings')).settings.eagerTranslate);
  check('옵션의 「페이지 전체를 바로 번역」 체크가 저장됨', saved === false);
  check('제공자 편집에 동시 요청 수 칸(브리지 기본 6 표시)', (await options.locator('#pconc').getAttribute('placeholder')) === '기본 6');
  await options.fill('#pconc', '3');
  await options.locator('#pconc').dispatchEvent('change');
  await options.waitForTimeout(300);
  const conc = await sw.evaluate(async () => (await chrome.storage.local.get('settings')).settings.providers[0].concurrency);
  check('제공자 동시 요청 수 저장', conc === 3);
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
