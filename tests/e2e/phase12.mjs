// 12단계 검증: 긴 번역이 멈추지 않는지. 느린 응답에는 중복 요청을 보내지 않고, 서비스 워커가 실제로 종료되면
// 바로 다시 연결해 보낸 문단을 다시 보낸다. (예전에는 90초가 지나면 느린 요청도 중복으로 다시 보내 브리지를 더 막히게 했다.)
// 실행: npm run build:e2e && node tests/e2e/phase12.mjs   (느린 응답 시험 때문에 2분 남짓 걸린다)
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

const translateCalls = (mock) => mock.calls.filter((c) => {
  try {
    return Array.isArray(JSON.parse(c.body.messages[0].content).items);
  } catch {
    return false;
  }
}).length;

async function run(delayMs, fn) {
  const mock = await startMock({ delayMs });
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
      const s = (await chrome.storage.local.get('settings')).settings ?? {};
      s.providers = [{ id: 'p1', kind: 'anthropic', name: 'Mock', model: 'm', baseUrl }];
      s.activeProviderId = 'p1';
      s.targetLang = 'ko';
      s.cacheMode = 'off';
      await chrome.storage.local.set({ settings: s, secrets: { p1: { apiKeys: ['sk-ant-test-0000'] } } });
    }, mock.url);
    const url = `${mock.url}/fixtures/article.html`;
    const page = await context.newPage();
    await page.goto(url);
    const tabId = await sw.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, url);
    const helper = await context.newPage();
    await helper.goto(`chrome-extension://${extId}/options.html`);
    await helper.evaluate((tabId) => chrome.runtime.sendMessage({ type: 'page.inject', tabId }), tabId);
    const status = () => helper.evaluate((tabId) => chrome.tabs.sendMessage(tabId, { type: 'page.status' }), tabId);
    await helper.evaluate((tabId) => chrome.tabs.sendMessage(tabId, { type: 'page.translate', scope: 'main' }), tabId);
    await fn({ mock, context, page, helper, status });
  } finally {
    await context.close();
    await mock.close();
  }
}

const waitDone = async (status, timeoutMs) => {
  const t0 = Date.now();
  for (;;) {
    const st = await status();
    if (st.total > 0 && st.done + st.failed >= st.total) return { st, sec: (Date.now() - t0) / 1000 };
    if (Date.now() - t0 > timeoutMs) return { st, sec: null };
    await new Promise((r) => setTimeout(r, 1000));
  }
};

try {
  // ---- 느린 응답(100초): 기다리고 중복 요청을 보내지 않는다 ----
  await run(100_000, async ({ mock, status }) => {
    const { st, sec } = await waitDone(status, 140_000);
    check('100초 걸리는 응답도 끝까지 기다려 번역 완료', sec !== null && st.failed === 0, `${st.done}/${st.total}, ${sec}초`);
    check('느린 응답에 중복 요청을 보내지 않음(예전: 90초에 같은 문단을 한 번 더 보냄)', translateCalls(mock) === 1, `번역 요청 ${translateCalls(mock)}건`);
  });

  // ---- 서비스 워커가 실제로 종료됨: 바로 다시 보내 완료 ----
  await run(6_000, async ({ mock, context, helper, status }) => {
    await new Promise((r) => setTimeout(r, 2000)); // 첫 요청이 모의 서버에 걸려 있는 동안
    const before = translateCalls(mock);
    const cdp = await context.newCDPSession(helper);
    await cdp.send('ServiceWorker.enable');
    await cdp.send('ServiceWorker.stopAllWorkers');
    const { st, sec } = await waitDone(status, 40_000);
    check('워커 종료 전 첫 요청은 보냈음', before === 1, `${before}건`);
    check('워커가 종료되면 다시 연결해 다시 보내고 번역 완료', sec !== null && st.failed === 0 && st.done === st.total, `${st.done}/${st.total}, ${sec}초`);
    check('다시 보낸 요청은 한 번뿐', translateCalls(mock) === 2, `번역 요청 ${translateCalls(mock)}건`);
    check('90초를 기다리지 않고 바로 복구(응답 6초 + 여유)', sec !== null && sec < 20, `${sec}초`);
  });
} catch (e) {
  console.error(e);
  check('예외 없이 완료', false, String(e));
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 통과`);
process.exit(failed.length ? 1 : 0);
