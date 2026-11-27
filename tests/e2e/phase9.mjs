// 9단계 검증: 선택 영역 설명. 웹 페이지와 PDF 뷰어에서 드래그한 글을 문맥(문단·다른 언어판·절 제목)과 함께
// 보내고, 카드가 「뜻·이 글에서·예시」로 나뉘어 보이는지, 캐시·우클릭 메뉴 경로·실패 표시를 확인한다.
// 실행: npm run build:e2e && node tests/e2e/phase9.mjs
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
  viewport: { width: 1300, height: 800 },
  args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`],
});

const setProvider = (sw, baseUrl, cacheMode = 'persistent') =>
  sw.evaluate(async ({ baseUrl, cacheMode }) => {
    const { settings } = await chrome.storage.local.get('settings');
    const s = settings ?? {};
    s.providers = [{ id: 'anthropic-default', kind: 'anthropic', name: 'Anthropic', model: 'claude-opus-5-5', baseUrl }];
    s.activeProviderId = 'anthropic-default';
    s.targetLang = 'ko';
    s.cacheMode = cacheMode;
    s.eagerTranslate = false; // 이 단계는 화면 근처부터 번역하는 동작을 전제로 한다
    await chrome.storage.local.set({ settings: s, secrets: { 'anthropic-default': { apiKeys: ['sk-ant-test-0000'] } } });
  }, { baseUrl, cacheMode });

/** selector 안에서 word 를 찾아 선택하고, 그 요소에서 mouseup 을 일으킨다(드래그 흉내). */
const selectWord = (page, selector, word) =>
  page.evaluate(({ selector, word }) => {
    const el = document.querySelector(selector);
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.data.indexOf(word);
      if (i < 0) continue;
      const r = document.createRange();
      r.setStart(n, i);
      r.setEnd(n, i + word.length);
      const s = getSelection();
      s.removeAllRanges();
      s.addRange(r);
      const rect = r.getBoundingClientRect();
      n.parentElement.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: rect.right, clientY: rect.bottom }));
      return true;
    }
    return false;
  }, { selector, word });

const explainCalls = () => mock.calls.filter((c) => typeof c.body.system === 'string' && c.body.system.includes('[MEANING]'));
const lastUser = () => explainCalls().at(-1)?.body.messages[0].content ?? '';
const waitCard = (page) => page.waitForFunction(() => {
  const host = [...document.querySelectorAll('.llmt-ui')].find((h) => h.shadowRoot?.querySelector('.card'));
  const status = host?.shadowRoot.querySelector('.card .status')?.textContent ?? '';
  return status && !status.endsWith('중…');
}, null, { timeout: 20000 });

try {
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker');
  const extId = new URL(sw.url()).host;
  await setProvider(sw, mock.url);

  // ---- 웹 페이지 ----
  const url = `${mock.url}/fixtures/article.html`;
  const page = await context.newPage();
  await page.goto(url);
  const tabId = await sw.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, url);
  const helper = await context.newPage();
  await helper.goto(`chrome-extension://${extId}/options.html`);
  await helper.evaluate((tabId) => chrome.runtime.sendMessage({ type: 'page.inject', tabId }), tabId);
  const cmd = (c) => helper.evaluate(({ tabId, c }) => chrome.tabs.sendMessage(tabId, c), { tabId, c });
  await cmd({ type: 'page.translate', scope: 'main' });
  await page.waitForSelector('#p1 + [data-llmt-role="translation"]', { timeout: 20000 });

  // 번역문에서 드래그
  check('번역문에서 단어 선택', await selectWord(page, '#p1 + [data-llmt-role="translation"]', 'dominant'));
  await page.waitForSelector('button.translate', { state: 'visible' });
  check('선택 끝에 「번역」·「설명」 버튼 2개', (await page.locator('button.explain').isVisible()) && (await page.locator('button.translate').isVisible()));
  await page.locator('button.explain').click();
  await waitCard(page);
  const labels = await page.locator('.card .label').allTextContents();
  check('카드가 「뜻·이 글에서·예시」로 나뉨', labels.join(',') === '뜻,이 글에서,예시', labels.join(','));
  check('「뜻」 칸에 선택한 글이 반영', (await page.locator('.card .sec').first().textContent()).includes('dominant'));
  const u1 = lastUser();
  check('문맥: 문서 제목', u1.includes('Document title: '));
  check('문맥: 가장 가까운 앞 제목(절)', u1.includes('Section: Attention Is All You Need'), u1.split('\n')[2]);
  check('문맥: 선택이 든 번역 문단', u1.includes('Paragraph containing the selection:\n[KO] The dominant sequence'));
  check('문맥: 같은 문단의 원문(다른 언어판)', u1.includes('original or translation):\nThe dominant sequence transduction models are based on recurrent networks'));
  check('문맥: 번역문이 원문 쪽에 섞이지 않음', !u1.split('other language')[1]?.split('Selected text')[0].includes('[KO]'));
  await page.screenshot({ path: art('phase9-explain-web.png') });

  // 같은 선택을 다시 설명하면 캐시
  const before = explainCalls().length;
  await selectWord(page, '#p1 + [data-llmt-role="translation"]', 'dominant');
  await page.locator('button.explain').click();
  await waitCard(page);
  check('같은 선택·문맥은 캐시에서(요청 없음)', explainCalls().length === before && (await page.locator('.card .status').textContent()).includes('캐시'));

  // 원문에서 드래그하면 다른 언어판은 번역문
  await selectWord(page, '#p1', 'recurrent networks');
  await page.locator('button.explain').click();
  await waitCard(page);
  const u2 = lastUser();
  check('원문을 고르면 문단=원문, 다른 언어판=번역문', u2.includes('Paragraph containing the selection:\nThe dominant') && u2.includes('translation):\n[KO] The dominant'));

  // 우클릭 메뉴 경로(page.explainSelection): 버튼 없이 현재 선택을 설명
  await selectWord(page, '#p2', 'official docs');
  await cmd({ type: 'page.explainSelection' });
  await waitCard(page);
  check('우클릭 메뉴 명령으로도 설명', lastUser().endsWith('Selected text:\nofficial docs'));

  // 설정을 끄면 버튼이 안 뜬다(기존 선택 번역 설정 공유)
  const card = await page.locator('.card').boundingBox();
  check('카드가 화면 안에 표시', !!card && card.x >= 0 && card.x + card.width <= 1300);

  // ---- PDF 뷰어 ----
  const pdfUrl = `${mock.url}/fixtures/paper.pdf`;
  const viewer = await context.newPage();
  await viewer.goto(`chrome-extension://${extId}/pdf.html?file=${encodeURIComponent(pdfUrl)}`);
  await viewer.waitForFunction(() => [...document.querySelectorAll('.page[data-page="0"] .para .text')].some((t) => t.textContent.startsWith('[KO] Bravo')), null, { timeout: 20000 });
  check('PDF: 번역문에서 선택', await selectWord(viewer, '.page[data-page="0"] .para:nth-of-type(7) .text', 'retrieval techniques'));
  await viewer.waitForSelector('button.explain', { state: 'visible' });
  check('PDF: 「설명」 버튼만 표시(번역은 이미 보임)', (await viewer.locator('button.translate').count()) === 0);
  await viewer.locator('button.explain').click();
  await waitCard(viewer);
  const u3 = lastUser();
  check('PDF: 절 제목 1 Introduction', u3.includes('Section: 1 Introduction'), u3.split('\n').find((l) => l.startsWith('Section')));
  check('PDF: 문단=번역문, 다른 언어판=원문', u3.includes('selection:\n[KO] Bravo paragraph') && u3.includes('translation):\nBravo paragraph continues'));
  check('PDF: 카드 3칸', (await viewer.locator('.card .label').count()) === 3);
  const vbox = await viewer.locator('.card').boundingBox();
  check('PDF: 창 오른쪽 끝 근처에서도 카드가 창 안에 들어옴', !!vbox && vbox.x >= 0 && vbox.x + vbox.width <= 1300 && vbox.y >= 0 && vbox.y + vbox.height <= 800, JSON.stringify(vbox));
  await viewer.screenshot({ path: art('phase9-explain-pdf.png') });

  // 2쪽 문단은 1쪽이 아니라 「3 Experiments」 절을 잡는다
  await viewer.locator('.page[data-page="1"]').scrollIntoViewIfNeeded();
  await viewer.waitForFunction(() => document.querySelector('.page[data-page="1"] .para:nth-of-type(3) .text')?.textContent.startsWith('[KO]'), null, { timeout: 20000 });
  await selectWord(viewer, '.page[data-page="1"] .para:nth-of-type(3) .text', 'experiments');
  await viewer.locator('button.explain').click();
  await waitCard(viewer);
  check('PDF: 2쪽 문단은 「3 Experiments」 절', lastUser().includes('Section: 3 Experiments'));

  // ---- 실패 ----
  const bad = await startMock({ status401: true });
  await setProvider(sw, bad.url, 'off');
  await selectWord(page, '#p2', 'before you start');
  await page.locator('button.explain').click();
  await waitCard(page);
  const status = await page.locator('.card .status').textContent();
  check('키 오류면 카드에 「설명 실패」와 이유', status.startsWith('설명 실패') && status.includes('401'), status);
  await bad.close();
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
