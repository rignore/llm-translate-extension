// tests/e2e/fixtures/paper.html 을 크롬으로 인쇄해 2단 논문 형태의 PDF 픽스처를 만든다.
import { chromium } from 'playwright';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const browser = await chromium.launch({ channel: 'chromium' });
const page = await browser.newPage();
await page.goto('file://' + path.join(dir, 'paper.html'));
await page.pdf({ path: path.join(dir, 'paper.pdf'), format: 'Letter', printBackground: true, preferCSSPageSize: true });
await browser.close();
console.log('wrote', path.join(dir, 'paper.pdf'));
