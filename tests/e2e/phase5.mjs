// 5단계 검증: 사이트 규칙(번역 안 함·제외 선택자·항상 번역 자동 주입), 호버 번역, 선택 번역, 토글.
// 실행: npm run build:e2e && node tests/e2e/phase5.mjs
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
  const url = `${mock.url}/fixtures/article.html`;
  const origin = `${mock.url}/*`;
  const setSettings = (patch) =>
    sw.evaluate(async ({ baseUrl, patch }) => {
      const { settings } = await chrome.storage.local.get('settings');
      const s = settings ?? {};
      s.providers = [{ id: 'anthropic-default', kind: 'anthropic', name: 'Anthropic', model: 'claude-opus-5-5', baseUrl }];
      s.activeProviderId = 'anthropic-default';
      s.targetLang = 'ko';
      s.cacheMode = 'off';
      Object.assign(s, patch);
      s.eagerTranslate = false; // 이 단계는 화면 근처부터 번역하는 동작을 전제로 한다
      await chrome.storage.local.set({ settings: s, secrets: { 'anthropic-default': { apiKeys: ['k'] } } });
    }, { baseUrl: mock.url, patch });
  const helper = await context.newPage();
  await helper.goto(`chrome-extension://${extId}/options.html`);
  async function openPage() {
    const page = await context.newPage();
    await page.goto(url);
    const tabId = await sw.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, url);
    await helper.evaluate((tabId) => chrome.runtime.sendMessage({ type: 'page.inject', tabId }), tabId);
    const cmd = (c) => helper.evaluate(({ tabId, c }) => chrome.tabs.sendMessage(tabId, c), { tabId, c });
    return { page, tabId, cmd };
  }
  const translated = (page) => page.evaluate(() => document.querySelectorAll('[data-llmt-role="translation"]').length);

  // ---- never 규칙 ----
  await setSettings({ siteRules: [{ match: origin, mode: 'never' }], hoverEnabled: true });
  {
    const { page, cmd } = await openPage();
    const st = await cmd({ type: 'page.translate', scope: 'main' });
    check('never 규칙: 번역이 막히고 이유가 상태에 실림', st.active === false && typeof st.blocked === 'string' && st.blocked.includes(origin), st.blocked);
    await page.keyboard.down('Shift');
    await page.locator('#bq').hover();
    await page.keyboard.up('Shift');
    await page.waitForTimeout(500);
    check('never 규칙: 호버도 막힘', (await translated(page)) === 0);
    await page.close();
  }

  // ---- exclude 선택자 ----
  await setSettings({ siteRules: [{ match: origin, mode: 'ask', exclude: ['#p2', 'table'] }] });
  {
    const { page, cmd } = await openPage();
    await cmd({ type: 'page.translate', scope: 'main' });
    await page.waitForFunction(() => document.querySelectorAll('[data-llmt-role="translation"]').length >= 6, null, { timeout: 20000 });
    await page.waitForTimeout(400);
    check('exclude 선택자: p2 와 표는 번역 안 됨', (await page.locator('#p2 + [data-llmt-role="translation"]').count()) === 0 && (await page.locator('table [data-llmt-role="translation"]').count()) === 0);
    check('exclude 선택자: 나머지는 번역됨', (await page.locator('#p1 + [data-llmt-role="translation"]').count()) === 1);
    await page.close();
  }

  // ---- include 선택자 ----
  await setSettings({ siteRules: [{ match: origin, mode: 'ask', include: ['ul'] }] });
  {
    const { page, cmd } = await openPage();
    await cmd({ type: 'page.translate', scope: 'main' });
    await page.waitForFunction(() => document.querySelectorAll('[data-llmt-role="translation"]').length >= 3, null, { timeout: 20000 });
    await page.waitForTimeout(400);
    check('include 선택자: 리스트만 번역', (await translated(page)) === 3 && (await page.locator('#p1 + [data-llmt-role="translation"]').count()) === 0);
    await page.close();
  }

  // ---- always 규칙: 주입 없이 열자마자 번역 ----
  await setSettings({ siteRules: [{ match: origin, mode: 'always' }] });
  const reg = await helper.evaluate(() => chrome.runtime.sendMessage({ type: 'siteRules.sync' }));
  check('always 규칙: 자동 주입 스크립트 등록', reg?.ok === true && reg?.data?.registered?.[0] === origin, JSON.stringify(reg));
  {
    const page = await context.newPage();
    await page.goto(url);
    await page.waitForFunction(() => document.querySelectorAll('[data-llmt-role="translation"]').length >= 9, null, { timeout: 20000 });
    check('always 규칙: 팝업 없이 열자마자 번역됨', true);
    await page.screenshot({ path: art('phase5-always.png') });
    await page.close();
  }
  await setSettings({ siteRules: [] });
  const reg2 = await helper.evaluate(() => chrome.runtime.sendMessage({ type: 'siteRules.sync' }));
  check('규칙을 지우면 등록 해제', reg2?.data?.registered?.length === 0);
  {
    const page = await context.newPage();
    await page.goto(url);
    await page.waitForTimeout(800);
    check('규칙 해제 뒤에는 자동 번역 안 됨', (await translated(page)) === 0);
    await page.close();
  }

  // ---- 호버 번역 ----
  await setSettings({ hoverEnabled: true, hoverKey: 'Shift' });
  {
    const { page } = await openPage();
    await page.locator('#bq').hover();
    await page.waitForTimeout(400);
    check('보조키 없이 호버하면 번역 안 됨', (await translated(page)) === 0);
    await page.keyboard.down('Shift');
    await page.locator('#bq').hover();
    await page.mouse.move(400, 0); // 다른 곳으로 살짝
    await page.locator('#bq').hover();
    await page.keyboard.up('Shift');
    await page.waitForSelector('#bq + [data-llmt-role="translation"]', { timeout: 10000 });
    check('Shift+호버: 그 문단만 번역', (await translated(page)) === 1);
    const bq = await page.locator('#bq + [data-llmt-role="translation"]').textContent();
    check('호버 번역 내용', bq.startsWith('[KO] Simplicity'), bq);
    await page.keyboard.down('Shift');
    await page.locator('#li3').hover();
    await page.keyboard.up('Shift');
    await page.waitForSelector('#li3 [data-llmt-role="translation"]', { timeout: 10000 });
    check('중첩 li 호버도 그 항목만', (await translated(page)) === 2);
    await page.screenshot({ path: art('phase5-hover.png') });
    await page.close();
  }

  // ---- 선택 번역 ----
  await setSettings({ selectionEnabled: true });
  {
    const { page } = await openPage();
    await page.evaluate(() => {
      const p = document.querySelector('#p1');
      const range = document.createRange();
      range.setStart(p.firstChild, 4);
      range.setEnd(p.firstChild, 40);
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      const r = range.getBoundingClientRect();
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: r.right, clientY: r.bottom }));
    });
    await page.waitForTimeout(200);
    const btnShown = await page.evaluate(() => {
      const host = [...document.querySelectorAll('.llmt-ui')].find((h) => h.shadowRoot?.querySelector('.bar'));
      const bar = host?.shadowRoot.querySelector('.bar');
      return bar && bar.querySelector('.translate') ? getComputedStyle(bar).display : 'none';
    });
    check('드래그하면 「번역」 버튼이 뜸', btnShown === 'flex');
    await page.evaluate(() => {
      const host = [...document.querySelectorAll('.llmt-ui')].find((h) => h.shadowRoot?.querySelector('.bar'));
      host.shadowRoot.querySelector('.translate').click();
    });
    await page.waitForFunction(() => {
      const host = [...document.querySelectorAll('.llmt-ui')].find((h) => h.shadowRoot?.querySelector('.card'));
      return host?.shadowRoot.querySelector('.body')?.textContent?.startsWith('[KO]');
    }, null, { timeout: 10000 });
    const body = await page.evaluate(() => [...document.querySelectorAll('.llmt-ui')].find((h) => h.shadowRoot?.querySelector('.card')).shadowRoot.querySelector('.body').textContent);
    check('선택 번역 카드에 결과', body.includes('dominant sequence transduction'), body);
    check('선택 번역은 DOM 을 바꾸지 않음', (await translated(page)) === 0 && (await page.locator('[data-llmt-id]').count()) === 0);
    await page.screenshot({ path: art('phase5-selection.png') });
    await page.close();
  }

  // ---- 토글(단축키·우클릭 메뉴가 보내는 명령) ----
  {
    const { page, cmd } = await openPage();
    const a = await cmd({ type: 'page.toggle', scope: 'main' });
    await page.waitForFunction(() => document.querySelectorAll('[data-llmt-role="translation"]').length >= 9, null, { timeout: 20000 });
    const b = await cmd({ type: 'page.toggle', scope: 'main' });
    check('toggle: 번역 → 원문 보기', a.active === true && b.active === false && (await translated(page)) === 0);
    const sel = await cmd({ type: 'page.translateSelection' });
    check('선택이 없을 때 translateSelection 은 조용히 무시', sel.active === false);
    await page.close();
  }

  // ---- manifest: 단축키·우클릭 메뉴 권한 ----
  const manifest = await sw.evaluate(() => chrome.runtime.getManifest());
  check('manifest 에 commands 2개·contextMenus 권한', Object.keys(manifest.commands ?? {}).length === 2 && manifest.permissions.includes('contextMenus'));
  const menus = await sw.evaluate(() => new Promise((r) => chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'probe', title: 'x', contexts: ['page'] }, () => r(chrome.runtime.lastError ? 'err' : 'ok'));
  })));
  check('contextMenus API 사용 가능', menus === 'ok');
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
