import { describe, expect, it } from 'vitest';
import { buildParagraphs, findColumnSplit, isTranslatable, toRun, type TextRun } from '@/pdf/layout';

// 글자 너비를 대략 0.5em 으로 잡아 줄을 만든다.
const W = 612;
function line(text: string, x: number, y: number, size = 10, font = 'F1'): TextRun {
  return { str: text, x, y, w: text.length * size * 0.5, size, font };
}

describe('toRun', () => {
  it('회전된 글자(arXiv 옆 도장)는 버린다', () => {
    expect(toRun({ str: 'arXiv:2410.20878v1', width: 100, height: 20 }, [0, -20, 20, 0, 30, 500])).toBeNull();
  });
  it('가로 글자는 위치·크기를 뷰포트 단위로 바꾼다', () => {
    const r = toRun({ str: 'Hello', width: 25, height: 10, fontName: 'F1' }, [10, 0, 0, -10, 72, 100]);
    expect(r).toEqual({ str: 'Hello', x: 72, y: 100, w: 25, size: 10, font: 'F1' });
  });
});

describe('buildParagraphs: 1단', () => {
  // 본문 폭 72~540(=468, 10pt 기준 약 93자). 들여쓰기 15.
  const L = 72;
  const full = (t: string, y: number) => ({ ...line(t, L, y), w: 468 });
  const runs: TextRun[] = [
    line('1 Introduction', L, 80, 14, 'Bold'),
    full('Large Language Models (LLMs) have significantly advanced the field of natural language process-', 110),
    full('ing (NLP), enabling applications from text generation to question answering. However, optimiz-', 122),
    line('ing the integration of external information remains challenging.', L, 134),
    { ...line('While RAG has proven successful, the process of selecting individual RAG techniques is often', L + 15, 146), w: 453 },
    line('not automated or optimized.', L, 158),
    line('3', 300, 760),
  ];
  const paras = buildParagraphs(runs, W, 0);

  it('제목·문단 2개로 묶고 쪽 번호는 버린다', () => {
    expect(paras.map((p) => p.kind)).toEqual(['heading', 'body', 'body']);
    expect(paras[0]!.text).toBe('1 Introduction');
  });
  it('줄 끝 하이픈으로 끊긴 단어를 붙인다', () => {
    expect(paras[1]!.text).toContain('natural language processing (NLP)');
    expect(paras[1]!.text).toContain('However, optimizing the integration');
    expect(paras[1]!.text.endsWith('remains challenging.')).toBe(true);
  });
  it('첫 줄 들여쓰기로 새 문단을 연다', () => {
    expect(paras[2]!.text).toBe('While RAG has proven successful, the process of selecting individual RAG techniques is often not automated or optimized.');
  });
  it('문단마다 원문 위치 상자를 남긴다', () => {
    expect(paras[1]!.box.x).toBe(L);
    expect(paras[1]!.box.y).toBeLessThan(110);
    expect(paras[1]!.box.y + paras[1]!.box.h).toBeGreaterThan(134);
  });
});

describe('buildParagraphs: 2단', () => {
  const runs: TextRun[] = [];
  // 전체 폭 제목
  runs.push({ ...line('AutoRAG: Automated Framework for RAG Pipeline', 150, 60, 16, 'Bold'), w: 312 });
  // 왼쪽 단 50~290, 오른쪽 단 322~562, 같은 높이에 줄이 나란히 있다.
  const leftText = ['Left column first paragraph starts here and', 'keeps going on the second line of the', 'left column until it ends.'];
  const rightText = ['Right column paragraph is read after the', 'whole left column within the same band', 'of the page.'];
  leftText.forEach((t, i) => runs.push({ ...line(t, 50, 100 + i * 12), w: i === leftText.length - 1 ? 120 : 240 }));
  rightText.forEach((t, i) => runs.push({ ...line(t, 322, 100 + i * 12), w: i === rightText.length - 1 ? 60 : 240 }));
  // 두 단을 채울 만큼 줄을 더 넣는다(2단 판정에는 글자 수가 충분해야 한다).
  for (let i = 0; i < 6; i++) {
    runs.push({ ...line(`More left text line number ${i} with enough words to fill`, 50, 160 + i * 12), w: 240 });
    runs.push({ ...line(`More right text line number ${i} with enough words to fill`, 322, 160 + i * 12), w: 240 });
  }

  it('두 단을 가르는 위치를 찾는다', () => {
    const s = findColumnSplit(runs, W);
    expect(s).not.toBeNull();
    expect(s!).toBeGreaterThan(290);
    expect(s!).toBeLessThan(322);
  });
  it('제목 → 왼쪽 단 → 오른쪽 단 순서로 읽고, 단을 섞지 않는다', () => {
    const paras = buildParagraphs(runs, W, 2);
    expect(paras[0]!.text).toBe('AutoRAG: Automated Framework for RAG Pipeline');
    expect(paras[0]!.kind).toBe('heading');
    expect(paras[1]!.text).toBe('Left column first paragraph starts here and keeps going on the second line of the left column until it ends.');
    const right = paras.findIndex((p) => p.text.startsWith('Right column paragraph'));
    const lastLeft = paras.findLastIndex((p) => p.text.includes('More left text'));
    expect(right).toBeGreaterThan(lastLeft);
    expect(paras.every((p) => !(p.text.includes('Left') && p.text.includes('Right')))).toBe(true);
    expect(paras[0]!.id).toBe('p2-0');
  });
  it('1단 본문은 2단으로 오인하지 않는다', () => {
    const one: TextRun[] = [];
    for (let i = 0; i < 20; i++) one.push({ ...line('A single column body line that spans the full text width of the page', 72, 100 + i * 12), w: 468 });
    expect(findColumnSplit(one, W)).toBeNull();
  });
});

describe('isTranslatable', () => {
  it('쪽 번호·수식 조각은 거르고 문장은 남긴다', () => {
    expect(isTranslatable('12')).toBe(false);
    expect(isTranslatable('x = ∑ i y i + b')).toBe(false);
    expect(isTranslatable('(1)')).toBe(false);
    expect(isTranslatable('Figure 1: Overview of AutoRAG.')).toBe(true);
  });
});
