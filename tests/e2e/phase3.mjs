// 3단계 검증: 번역 캐시(재방문 시 API 호출 0건, off 모드, 비우기)와 스타일 프리셋.
// 실행: npm run build:e2e && node tests/e2e/phase3.mjs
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
  const setSettings = (patch) =>
    sw.evaluate(async ({ baseUrl, patch }) => {
      const { settings } = await chrome.storage.local.get('settings');
      const s = settings ?? {};
      s.providers = [{ id: 'anthropic-default', kind: 'anthropic', name: 'Anthropic', model: 'claude-opus-5-5', baseUrl }];
      s.activeProviderId = 'anthropic-default';
      s.targetLang = 'ko';
      Object.assign(s, patch);
      s.eagerTranslate = false; // 이 단계는 화면 근처부터 번역하는 동작을 전제로 한다
      await chrome.storage.local.set({ settings: s, secrets: { 'anthropic-default': { apiKeys: ['k'] } } });
    }, { baseUrl: mock.url, patch });
  await setSettings({ cacheMode: 'persistent', stylePreset: 'underline' });

  const helper = await context.newPage();
  await helper.goto(`chrome-extension://${extId}/options.html`);
  const url = `${mock.url}/fixtures/article.html`;

  async function translateOnce() {
    const page = await context.newPage();
    await page.goto(url);
    const tabId = await sw.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, url);
    await helper.evaluate((tabId) => chrome.runtime.sendMessage({ type: 'page.inject', tabId }), tabId);
    const cmd = (c) => helper.evaluate(({ tabId, c }) => chrome.tabs.sendMessage(tabId, c), { tabId, c });
    await cmd({ type: 'page.translate', scope: 'main' });
    await page.waitForFunction(() => document.querySelectorAll('[data-llmt-role="translation"]').length >= 9, null, { timeout: 20000 });
    await page.waitForTimeout(600);
    const status = await cmd({ type: 'page.status' });
    return { page, status, cmd };
  }

  // 1회차: API 호출이 일어난다
  const first = await translateOnce();
  const callsAfterFirst = mock.calls.length;
  check('첫 번역은 API 를 부른다', callsAfterFirst >= 1, `${callsAfterFirst} 요청`);
  check('스타일 프리셋이 html 속성으로 적용', (await first.page.locator('html').getAttribute('data-llmt-style')) === 'underline');
  const deco = await first.page.locator('[data-llmt-role="translation"]').first().evaluate((el) => getComputedStyle(el).textDecorationLine);
  check('밑줄 프리셋 CSS 적용', deco.includes('underline'), deco);
  await first.page.screenshot({ path: art('phase3-underline.png') });
  await first.page.close();

  // 2회차: 같은 페이지를 다시 열면 캐시만으로 채워져 API 호출이 0건이다
  const second = await translateOnce();
  check('재방문 번역은 API 호출 0건', mock.calls.length === callsAfterFirst, `${mock.calls.length - callsAfterFirst} 추가 요청`);
  // #far 문단은 화면 밖이라 스크롤 전까지 대기 상태다(지연 번역). 보이는 10개가 전부 캐시로 채워져야 한다.
  check('재방문 번역도 보이는 문단 전부 완료', second.status.done === second.status.total - 1 && second.status.failed === 0 && second.status.inFlight === 0, JSON.stringify(second.status));
  const pillText = await second.page.evaluate(() => {
    // closed shadow root 라 바깥에서 못 읽는다. 대신 번역 노드 수로 확인한다.
    return document.querySelectorAll('[data-llmt-role="translation"]').length;
  });
  check('재방문 번역 노드 수', pillText >= 9, `${pillText}`);
  await second.page.close();

  // 캐시 통계·비우기
  const stats = await helper.evaluate(() => chrome.runtime.sendMessage({ type: 'cache.stats' }));
  check('캐시 통계에 항목이 잡힌다', stats?.data?.persistent?.count >= 9, JSON.stringify(stats?.data?.persistent));
  await helper.evaluate(() => chrome.runtime.sendMessage({ type: 'cache.clear' }));
  const statsAfter = await helper.evaluate(() => chrome.runtime.sendMessage({ type: 'cache.stats' }));
  check('캐시 비우기 뒤 0개', statsAfter?.data?.persistent?.count === 0, JSON.stringify(statsAfter?.data?.persistent));
  const settingsKept = await sw.evaluate(async () => (await chrome.storage.local.get('settings')).settings?.targetLang);
  check('캐시 비우기가 설정은 남긴다', settingsKept === 'ko');

  // 3회차: 비운 뒤라 다시 API 를 부른다
  const third = await translateOnce();
  check('캐시를 비우면 다시 API 호출', mock.calls.length > callsAfterFirst, `${mock.calls.length - callsAfterFirst} 추가 요청`);
  await third.page.close();

  // off 모드: 저장하지 않으므로 연속 두 번 모두 호출한다
  await setSettings({ cacheMode: 'off' });
  await helper.evaluate(() => chrome.runtime.sendMessage({ type: 'cache.clear' }));
  const base = mock.calls.length;
  const p4 = await translateOnce();
  await p4.page.close();
  const afterP4 = mock.calls.length;
  const p5 = await translateOnce();
  await p5.page.close();
  check('off 모드는 매번 API 호출', afterP4 > base && mock.calls.length > afterP4);

  // 프롬프트를 바꾸면 이전 캐시를 쓰지 않는다
  await setSettings({ cacheMode: 'persistent' });
  const p6 = await translateOnce(); // 캐시 채움
  await p6.page.close();
  const beforePrompt = mock.calls.length;
  await setSettings({ promptTemplate: 'Translate to {{to}} briefly. Keep tags.' });
  const p7 = await translateOnce();
  await p7.page.close();
  check('프롬프트가 바뀌면 캐시를 쓰지 않는다', mock.calls.length > beforePrompt);
} catch (e) {
  console.error(e);
  results.push({ name: '예외 없이 완료', ok: false });
} finally {
  await context.close();
  await mock.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 통과`);
process.exit(failed.length ? 1 : 0);
