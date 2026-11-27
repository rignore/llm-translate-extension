// 실제 PDF(크롬이 2단 HTML 을 인쇄해 만든 tests/e2e/fixtures/paper.pdf)를 pdf.js 로 읽어 문단 복원을 확인한다.
// 픽스처를 다시 만들려면: node tests/e2e/make-pdf-fixture.mjs
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { buildParagraphs, toRun, type PdfParagraph, type TextRun } from '@/pdf/layout';

async function load(): Promise<PdfParagraph[][]> {
  const data = new Uint8Array(readFileSync('tests/e2e/fixtures/paper.pdf'));
  const pdf = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
  const pages: PdfParagraph[][] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const runs: TextRun[] = [];
    for (const item of tc.items) {
      if (!('str' in item)) continue;
      const r = toRun(item, pdfjs.Util.transform(vp.transform, item.transform));
      if (r) runs.push(r);
    }
    pages.push(buildParagraphs(runs, vp.width, i - 1));
  }
  return pages;
}

describe('2단 논문 PDF 픽스처', async () => {
  const pages = await load();
  const first = (p: PdfParagraph[]) => p.map((x) => x.text.split(' ')[0]);

  it('3쪽 모두 읽는다', () => expect(pages).toHaveLength(3));
  it('1쪽: 제목·초록(전체 폭) 뒤 왼쪽 단, 오른쪽 단 순서', () => {
    expect(first(pages[0]!)).toEqual(['Sample', 'Abstract', 'Abstract', '1', 'Alpha', 'Bravo', 'Charlie', '2', 'Delta', 'Echo', 'Foxtrot']);
  });
  it('두 단의 줄을 섞지 않고 문단 전체를 그대로 복원한다', () => {
    const bravo = pages[0]!.find((p) => p.text.startsWith('Bravo'))!;
    expect(bravo.text).toBe(
      'Bravo paragraph continues in the first column and explains that many retrieval techniques exist, including dense retrieval, sparse retrieval, hybrid scoring and reranking, and that their quality differs across datasets.',
    );
  });
  it('회전한 arXiv 도장과 수식 줄은 번역 대상에서 뺀다', () => {
    const all = pages.flat().map((p) => p.text).join('\n');
    expect(all).not.toContain('arXiv:9999');
    expect(all).not.toContain('f ( x )');
  });
  it('번호 붙은 절 제목은 heading 으로 표시한다', () => {
    expect(pages[0]!.filter((p) => p.kind === 'heading').map((p) => p.text)).toEqual(['Sample Paper on Retrieval Pipelines', '1 Introduction', '2 Method']);
  });
  it('2·3쪽', () => {
    expect(first(pages[1]!)).toEqual(['3', 'Golf', 'Hotel', 'India', '4', 'Juliet']);
    expect(first(pages[2]!)).toEqual(['Appendix', 'Kilo']);
  });
});
