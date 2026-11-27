// 6단계 검증: 사용량 기록·비용 추정, 설정 내보내기/가져오기, 다크 모드 렌더링.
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
  channel: 'chromium', headless: true, colorScheme: 'dark',
  args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
});

try {
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker');
  const extId = new URL(sw.url()).host;
  await sw.evaluate(async (baseUrl) => {
    const { settings } = await chrome.storage.local.get('settings');
    const s = settings ?? {};
    s.providers = [{ id: 'anthropic-default', kind: 'anthropic', name: 'Anthropic', model: 'claude-opus-5-5', baseUrl, presetId: 'anthropic' }];
    s.activeProviderId = 'anthropic-default';
    s.targetLang = 'ko';
    s.cacheMode = 'off';
    s.siteRules = [{ match: 'https://news.ycombinator.com/*', mode: 'always' }];
    s.glossary = 'transformer = 트랜스포머';
    s.eagerTranslate = false; // 이 단계는 화면 근처부터 번역하는 동작을 전제로 한다
    await chrome.storage.local.set({ settings: s, secrets: { 'anthropic-default': { apiKeys: ['sk-ant-test-0000'] } } });
  }, mock.url);
  const helper = await context.newPage();
  await helper.goto(`chrome-extension://${extId}/options.html`);

  // ---- 다크 모드: 페이지 UI(떠 있는 표시) + 번역 ----
  const url = `${mock.url}/fixtures/dark.html`;
  const page = await context.newPage();
  await page.goto(url);
  const tabId = await sw.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, url);
  await helper.evaluate((tabId) => chrome.runtime.sendMessage({ type: 'page.inject', tabId }), tabId);
  await helper.evaluate(({ tabId }) => chrome.tabs.sendMessage(tabId, { type: 'page.translate', scope: 'main' }), { tabId });
  await page.waitForFunction(() => document.querySelectorAll('[data-llmt-role="translation"]').length >= 3, null, { timeout: 20000 });
  await page.waitForTimeout(300);
  const pillBg = await page.evaluate(() => {
    const host = [...document.querySelectorAll('.llmt-ui')][0];
    const css = host.shadowRoot?.querySelector('style')?.textContent ?? '';
    return css.includes('background: #2b2b2b') ? 'dark' : 'light';
  });
  check('어두운 페이지에서 떠 있는 표시가 어두운 배경을 고른다', pillBg === 'dark');
  await page.screenshot({ path: art('phase6-dark-page.png') });

  // ---- 사용량 기록 ----
  await page.waitForTimeout(300);
  const usage = await helper.evaluate(() => chrome.runtime.sendMessage({ type: 'usage.get' }));
  const entry = usage?.data?.usage?.[usage.data.month]?.['anthropic-default']?.['claude-opus-5-5'];
  check('번역 뒤 이번 달 사용량이 기록됨', entry && entry.requests >= 1 && entry.inputTokens >= 100 && entry.outputTokens >= 50, JSON.stringify(entry));
  await helper.reload();
  await helper.waitForSelector('h2:has-text("이번 달 사용량")');
  const usageText = await helper.locator('section:has(h2:has-text("이번 달 사용량"))').textContent();
  check('옵션에 사용량 표와 추정 비용', usageText.includes('claude-opus-5-5') && /\$\d+\.\d{3}/.test(usageText), usageText.replace(/\s+/g, ' ').slice(0, 160));

  // ---- 다크 모드: 옵션·팝업 ----
  const bodyBg = await helper.evaluate(() => getComputedStyle(document.body).backgroundColor);
  check('옵션 페이지가 다크 배경으로 렌더', bodyBg === 'rgb(30, 30, 30)', bodyBg);
  await helper.screenshot({ path: art('phase6-options-dark.png'), fullPage: true });
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extId}/popup.html`);
  await popup.waitForSelector('.meta');
  check('팝업이 다크 배경으로 렌더', (await popup.evaluate(() => getComputedStyle(document.body).backgroundColor)) === 'rgb(30, 30, 30)');
  await popup.screenshot({ path: art('phase6-popup-dark.png') });
  await popup.close();

  // ---- 내보내기(키 제외 / 포함) ----
  const noKeys = await helper.evaluate(() => chrome.runtime.sendMessage({ type: 'settings.export', includeKeys: false }));
  check('내보내기 기본은 키 제외', noKeys?.data?.app === 'llm-translate-extension' && noKeys.data.secrets === undefined && noKeys.data.settings.glossary.includes('트랜스포머'));
  const withKeys = await helper.evaluate(() => chrome.runtime.sendMessage({ type: 'settings.export', includeKeys: true }));
  check('키 포함 내보내기', withKeys?.data?.secrets?.['anthropic-default']?.apiKeys?.[0] === 'sk-ant-test-0000');
  const download = helper.waitForEvent('download');
  await helper.getByRole('button', { name: '설정 내보내기(JSON)' }).click();
  const dl = await download;
  check('옵션의 내보내기 버튼이 JSON 파일을 내려받음', dl.suggestedFilename().startsWith('llm-translate-settings-') && dl.suggestedFilename().endsWith('.json'), dl.suggestedFilename());

  // ---- 가져오기: 설정을 바꾼 뒤 파일로 되돌린다 ----
  await sw.evaluate(async () => {
    const { settings } = await chrome.storage.local.get('settings');
    settings.glossary = '';
    settings.siteRules = [];
    settings.targetLang = 'ja';
    await chrome.storage.local.set({ settings, secrets: {} });
  });
  const bundle = JSON.stringify(withKeys.data);
  await helper.reload();
  await helper.waitForSelector('#import');
  await helper.setInputFiles('#import', { name: 'settings.json', mimeType: 'application/json', buffer: Buffer.from(bundle) });
  await helper.waitForSelector('text=제공자 1개, 사이트 규칙 1개, 키 1개', { timeout: 10000 });
  const restored = await sw.evaluate(async () => {
    const { settings, secrets } = await chrome.storage.local.get(['settings', 'secrets']);
    return { lang: settings.targetLang, glossary: settings.glossary, rules: settings.siteRules.length, key: secrets?.['anthropic-default']?.apiKeys?.[0] };
  });
  check('가져오기로 언어·용어집·규칙·키가 복원', restored.lang === 'ko' && restored.glossary.includes('트랜스포머') && restored.rules === 1 && restored.key === 'sk-ant-test-0000', JSON.stringify(restored));
  check('가져온 뒤 자동 주입 스크립트 재등록', (await sw.evaluate(() => chrome.scripting.getRegisteredContentScripts())).some((s) => s.matches.includes('https://news.ycombinator.com/*')));

  // ---- 잘못된 파일 ----
  await helper.setInputFiles('#import', { name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{"hello":1}') });
  await helper.waitForSelector('text=이 확장이 내보낸 설정 파일이 아닙니다', { timeout: 10000 });
  check('다른 파일은 거부', true);

  // ---- 사용량 지우기 ----
  await helper.getByRole('button', { name: '사용량 기록 지우기' }).click();
  await helper.waitForSelector('text=아직 기록이 없습니다');
  check('사용량 기록 지우기', true);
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
