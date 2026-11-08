// 7단계 검증: 로컬 브리지(가짜 claude/codex CLI)로 OpenAI 호환 경로를 통해 페이지를 번역한다.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMock } from './mock-anthropic.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const extPath = path.join(root, '.output/chrome-mv3-e2e');
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

// 가짜 CLI 로 브리지를 띄운다
const PORT = 18787;
const bridge = spawn(process.execPath, [path.join(root, 'tools/bridge/server.mjs'), '--port', String(PORT), '--claude-cmd', path.join(here, 'fakes/fake-claude.mjs'), '--codex-cmd', path.join(here, 'fakes/fake-codex.mjs')], { stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((resolve) => bridge.stdout.on('data', (d) => { if (String(d).includes('/v1')) resolve(); }));
const bridgeUrl = `http://127.0.0.1:${PORT}/v1`;

const pages = await startMock();
const context = await chromium.launchPersistentContext('', { channel: 'chromium', headless: true, args: [`--disable-extensions-except=${extPath}`, `--load-extension=${extPath}`] });
try {
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker');
  const extId = new URL(sw.url()).host;

  const models = await (await fetch(`${bridgeUrl}/models`)).json();
  check('브리지 /v1/models 가 claude-code·codex 를 나열', models.data.some((m) => m.id === 'claude-code') && models.data.some((m) => m.id === 'codex'));

  // 옵션 UI 로 프리셋 추가 → 주소를 테스트 포트로 바꿈
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extId}/options.html`);
  await options.waitForSelector('.providers');
  await options.selectOption('select[aria-label="추가할 제공자"]', 'claude-code-bridge');
  await options.getByRole('button', { name: '제공자 추가' }).click();
  await options.waitForSelector('h2:has-text("편집: Claude Code (로컬 브리지)")');
  check('프리셋 기본 주소가 127.0.0.1:8787', (await options.inputValue('#baseurl')) === 'http://127.0.0.1:8787/v1');
  check('키 없이도 연결 테스트 버튼이 활성', await options.getByRole('button', { name: '연결 테스트' }).isEnabled());
  await options.fill('#baseurl', bridgeUrl);
  await options.getByRole('button', { name: '주소 저장·권한 요청' }).click();
  await options.waitForSelector('text=접근 권한 있음');
  await options.getByRole('button', { name: '연결 테스트' }).click();
  await options.waitForSelector('.result', { timeout: 20000 });
  const rt = (await options.locator('.result').textContent()).trim();
  check('브리지 연결 테스트 성공(키 없음)', rt.includes('성공') && rt.includes('안녕, 세계'), rt);
  await options.getByRole('button', { name: '모델 목록 불러오기' }).click();
  await options.waitForSelector('select#model', { timeout: 10000 });
  check('모델 목록에 claude-code:haiku', (await options.locator('select#model option').allTextContents()).includes('claude-code:haiku'));
  await options.locator('.providers li').nth(1).locator('input[type=radio]').check();
  await options.waitForTimeout(300);

  // 페이지 번역(Claude Code 브리지)
  const url = `${pages.url}/fixtures/article.html`;
  const page = await context.newPage();
  await page.goto(url);
  const tabId = await sw.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, url);
  await options.evaluate((tabId) => chrome.runtime.sendMessage({ type: 'page.inject', tabId }), tabId);
  const cmd = (c) => options.evaluate(({ tabId, c }) => chrome.tabs.sendMessage(tabId, c), { tabId, c });
  await cmd({ type: 'page.translate', scope: 'main' });
  await page.waitForFunction(() => document.querySelectorAll('[data-llmt-role="translation"]').length >= 9, null, { timeout: 30000 });
  const p1 = await page.locator('#p1 + [data-llmt-role="translation"]').innerHTML();
  check('Claude Code 브리지로 번역·태그 복원', p1.startsWith('[CC] ') && p1.includes('<a href="/rnn">recurrent networks</a>'), p1);
  check('Anthropic API 는 호출되지 않음', pages.calls.length === 0);
  await cmd({ type: 'page.restore' });

  // Codex 브리지로 전환
  await options.selectOption('select[aria-label="추가할 제공자"]', 'codex-bridge');
  await options.getByRole('button', { name: '제공자 추가' }).click();
  await options.waitForSelector('h2:has-text("편집: Codex (로컬 브리지)")');
  await options.fill('#baseurl', bridgeUrl);
  await options.getByRole('button', { name: '주소 저장·권한 요청' }).click();
  await options.waitForSelector('text=접근 권한 있음');
  await options.locator('.providers li').nth(2).locator('input[type=radio]').check();
  await options.waitForTimeout(300);
  await cmd({ type: 'page.translate', scope: 'main' });
  await page.waitForFunction(() => document.querySelectorAll('[data-llmt-role="translation"]').length >= 9, null, { timeout: 30000 });
  const p1b = await page.locator('#p1 + [data-llmt-role="translation"]').innerHTML();
  check('Codex 브리지로 번역', p1b.startsWith('[CX] '), p1b.slice(0, 60));
  const st = await cmd({ type: 'page.status' });
  check('실패 0', st.failed === 0, JSON.stringify(st));

  // 사용량: 브리지도 토큰 수를 돌려주므로 기록된다
  const usage = await options.evaluate(() => chrome.runtime.sendMessage({ type: 'usage.get' }));
  const month = usage.data.usage[usage.data.month] ?? {};
  check('브리지 사용량도 기록(단가 미등록)', !!month['claude-code-bridge'] && !!month['codex-bridge']);

  // 모델 미지원 오류 전달
  await options.fill('#model', 'codex:bad-model');
  await options.locator('#model').blur();
  await options.waitForTimeout(200);
  await options.getByRole('button', { name: '연결 테스트' }).click();
  await options.waitForSelector('.result', { timeout: 20000 });
  const bad = (await options.locator('.result').textContent()).trim();
  check('미지원 모델 오류가 사용자 문장으로 전달', bad.includes('실패') && bad.includes('--codex-model'), bad.slice(0, 120));
} catch (e) {
  console.error(e);
  results.push({ name: '예외 없이 완료', ok: false });
} finally {
  await context.close();
  await pages.close();
  bridge.kill();
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 통과`);
process.exit(failed.length ? 1 : 0);
