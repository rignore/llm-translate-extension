// 8단계 검증: PDF 번역 뷰어. 2단 논문 PDF 를 뷰어로 열어 문단별 번역·읽는 순서·지연 번역·보기 전환·
// 파일 직접 열기·실패 표시와 다시 시도를 확인한다.
// 실행: npm run build:e2e && node tests/e2e/phase8.mjs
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
  viewport: { width: 1400, height: 600 },
  args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
});

const setProvider = (sw, baseUrl) =>
  sw.evaluate(async (baseUrl) => {
    const { settings } = await chrome.storage.local.get('settings');
    const s = settings ?? {};
    s.providers = [{ id: 'anthropic-default', kind: 'anthropic', name: 'Anthropic', model: 'claude-opus-5-5', baseUrl }];
    s.activeProviderId = 'anthropic-default';
    s.targetLang = 'ko';
    s.cacheMode = 'off';
    s.eagerTranslate = false; // 이 단계는 화면 근처부터 번역하는 동작을 전제로 한다
    await chrome.storage.local.set({ settings: s, secrets: { 'anthropic-default': { apiKeys: ['sk-ant-test-0000'] } } });
  }, baseUrl);

try {
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker');
  const extId = new URL(sw.url()).host;
  await setProvider(sw, mock.url);

  // ---- 주소로 열기 ----
  const pdfUrl = `${mock.url}/fixtures/paper.pdf`;
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extId}/pdf.html?file=${encodeURIComponent(pdfUrl)}`);
  await page.waitForSelector('.page canvas', { timeout: 20000 });
  check('PDF 를 열어 페이지 3개 자리를 만든다', (await page.locator('.page').count()) === 3);
  check('원본 PDF 링크', (await page.locator('#source').getAttribute('href')) === pdfUrl);

  await page.waitForFunction(() => {
    const first = document.querySelector('.page[data-page="0"]');
    const texts = first ? [...first.querySelectorAll('.para .text')] : [];
    return texts.length > 0 && texts.every((t) => t.textContent.startsWith('[KO] '));
  }, null, { timeout: 20000 });
  const p0 = await page.locator('.page[data-page="0"] .para .text').allTextContents();
  check('1쪽 문단이 모두 번역됨', p0.length === 11 && p0.every((t) => t.startsWith('[KO] ')), `${p0.length}개`);
  const order = p0.map((t) => t.slice(5).split(' ')[0]);
  check('읽는 순서: 제목 → 초록 → 왼쪽 단 → 오른쪽 단', order.join(',') === 'Sample,Abstract,Abstract,1,Alpha,Bravo,Charlie,2,Delta,Echo,Foxtrot', order.join(','));
  check('절 제목은 heading 으로 표시', (await page.locator('.page[data-page="0"] .para.heading').count()) === 3);
  const bravo = p0.find((t) => t.includes('Bravo'));
  check('번역 요청에 단을 섞지 않은 문단 원문이 들어감', bravo?.endsWith('their quality differs across datasets.'), bravo);
  check('arXiv 도장·수식 줄은 요청하지 않음', !mock.calls.some((c) => JSON.stringify(c.body).includes('arXiv:9999') || JSON.stringify(c.body).includes('f ( x )')));
  check('사용자 메시지는 이스케이프된 평문', mock.calls.every((c) => !/<\d+>/.test(c.body.messages[0].content)));

  // 지연 번역: 3쪽은 화면 근처로 오기 전까지 요청하지 않는다.
  const askedKilo = () => mock.calls.some((c) => c.body.messages[0].content.includes('Kilo paragraph'));
  const kiloBefore = askedKilo();
  await page.locator('.page[data-page="2"]').scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelector('.page[data-page="2"] .para .text')?.textContent.startsWith('[KO] '), null, { timeout: 20000 });
  check('3쪽은 스크롤한 뒤에 번역(지연 번역)', !kiloBefore && askedKilo());
  const status = await page.locator('#status').textContent();
  check('상단 진행 표시', /번역 완료 \d+문단/.test(status) && status.includes('3/3쪽 읽음'), status);

  // 강조 표시: 번역 문단에 마우스를 올리면 원문 위치가 표시된다.
  await page.locator('.page[data-page="0"] .para').nth(4).hover();
  check('번역 문단에 마우스를 올리면 원문 위치 강조', (await page.locator('.page[data-page="0"] .mark.on').count()) === 1);
  await page.locator('.page[data-page="0"]').scrollIntoViewIfNeeded();
  await page.screenshot({ path: art('phase8-viewer.png') });

  // 보기 전환
  await page.check('#show-original');
  check('「원문 글자도 보기」로 원문 문단 표시', await page.locator('.page[data-page="0"] .para .orig').first().isVisible());
  await page.check('#hide-pdf');
  check('「번역문만 크게 보기」로 PDF 그림 숨김', !(await page.locator('.page[data-page="0"] .pdf-page').isVisible()));
  await page.reload();
  await page.waitForSelector('.page');
  check('보기 설정이 다시 열어도 유지', (await page.isChecked('#hide-pdf')) && (await page.isChecked('#show-original')));
  await page.uncheck('#hide-pdf');
  await page.uncheck('#show-original');

  // ---- 실패와 다시 시도 ----
  const bad = await startMock({ status401: true });
  await setProvider(sw, bad.url);
  const failing = await context.newPage();
  await failing.goto(`chrome-extension://${extId}/pdf.html?file=${encodeURIComponent(pdfUrl)}`);
  await failing.waitForSelector('.para .text.failed', { timeout: 20000 });
  check('키 오류면 문단에 실패 사유 표시', (await failing.locator('.para .text.failed').first().textContent()).includes('번역하지 못했습니다'));
  check('「실패한 문단 다시 번역」 버튼 표시', await failing.locator('#retry').isVisible());
  await setProvider(sw, mock.url);
  await failing.click('#retry');
  await failing.waitForFunction(() => document.querySelectorAll('.para .text.failed').length === 0 && document.querySelector('.para .text')?.textContent.startsWith('[KO] '), null, { timeout: 20000 });
  check('다시 시도하면 번역됨', await failing.locator('#retry').isHidden());
  await bad.close();
  await failing.close();

  // ---- 파일 직접 열기 ----
  const local = await context.newPage();
  await local.goto(`chrome-extension://${extId}/pdf.html`);
  check('주소 없이 열면 파일 고르기 안내', (await local.locator('#notice').textContent()).includes('PDF 파일을 고르거나'));
  await local.setInputFiles('#file', path.join(here, 'fixtures/paper.pdf'));
  await local.waitForFunction(() => document.querySelector('.para .text')?.textContent.startsWith('[KO] '), null, { timeout: 20000 });
  check('「PDF 파일 열기」로 고른 파일도 번역', (await local.locator('#title').textContent()).length > 0);
  await local.close();

  // ---- 서비스 워커의 PDF 판별 ----
  const helper = await context.newPage();
  await helper.goto(`chrome-extension://${extId}/options.html`);
  const viewerTab = await sw.evaluate(async () => (await chrome.tabs.query({})).find((t) => t.url?.includes('/pdf.html'))?.id);
  const det = await helper.evaluate((tabId) => chrome.runtime.sendMessage({ type: 'pdf.detect', tabId }), viewerTab);
  check('뷰어 탭은 viewer 로 판별', det?.ok && det.data.viewer === true && det.data.pdf === false);
  await page.goto(`${mock.url}/fixtures/article.html`);
  const htmlTab = await sw.evaluate(async (url) => (await chrome.tabs.query({ url }))[0]?.id, `${mock.url}/fixtures/article.html`);
  const det2 = await helper.evaluate((tabId) => chrome.runtime.sendMessage({ type: 'pdf.detect', tabId }), htmlTab);
  check('일반 HTML 페이지는 PDF 가 아님', det2?.ok && det2.data.pdf === false && det2.data.viewer === false);
  const opened = await helper.evaluate((tabId) => chrome.runtime.sendMessage({ type: 'pdf.open', tabId }), htmlTab);
  await page.waitForURL(/\/pdf\.html\?file=/, { timeout: 10000 });
  check('pdf.open 은 같은 탭을 뷰어 주소로 바꾼다', opened?.ok && decodeURIComponent(new URL(page.url()).searchParams.get('file')) === `${mock.url}/fixtures/article.html`);
  await page.waitForSelector('#notice:not([hidden])', { timeout: 10000 });
  check('PDF 가 아닌 파일이면 열 수 없다고 안내', (await page.locator('#notice').textContent()).includes('PDF 를 열 수 없습니다'));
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
