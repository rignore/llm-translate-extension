// PDF 글자 조각을 번역할 문단으로 다시 묶는다.
// PDF 에는 문단 정보가 없고 "어느 위치에 어떤 글자를 그린다"는 조각만 있다. 그래서 위치·글자 크기·
// 들여쓰기·줄 간격을 보고 문단을 추정한다. pdf.js 에 의존하지 않는 순수 함수로 두어 단위 테스트한다.
//
// 좌표계: 페이지 왼쪽 위가 원점, 아래로 갈수록 y 가 커진다(뷰어 배율 1 기준 단위).

/** 글자 조각 하나. y 는 글자 기준선(baseline) 위치다. */
export interface TextRun {
  str: string;
  x: number;
  y: number;
  w: number;
  /** 글자 크기 */
  size: number;
  font?: string;
}

export interface PdfParagraph {
  id: string;
  text: string;
  kind: 'heading' | 'body';
  /** 원문 위치(왼쪽 위 기준). 뷰어가 원문 페이지 위에 강조 표시할 때 쓴다. */
  box: { x: number; y: number; w: number; h: number };
}

interface Line {
  runs: TextRun[];
  x0: number;
  x1: number;
  y: number;
  size: number;
  font: string;
  text: string;
  region: Region;
}

type Region = 'full' | 'left' | 'right';

/** pdf.js 텍스트 항목(transform 은 이미 뷰포트 좌표로 바꾼 것)을 TextRun 으로 바꾼다. 회전된 글자(arXiv 옆 도장 등)는 버린다. */
export function toRun(item: { str: string; width: number; height: number; fontName?: string }, t: number[]): TextRun | null {
  const [a, b, c, d, e, f] = t as [number, number, number, number, number, number];
  // 가로로 쓴 글자만: b·c 가 0 이 아니면 회전·기울임이다.
  if (Math.abs(b) > 0.01 * Math.abs(a) || Math.abs(c) > 0.01 * Math.abs(d)) return null;
  if (a <= 0) return null; // 좌우가 뒤집힌 글자
  const size = Math.abs(d) || item.height;
  if (!item.str || size <= 0) return null;
  // item.width 는 PDF 단위라 가로 배율 a / size 를 곱해 뷰포트 단위로 맞춘다.
  const scale = Math.abs(d) > 0 && item.height > 0 ? Math.abs(d) / item.height : 1;
  return { str: item.str, x: e, y: f, w: item.width * scale, size, font: item.fontName };
}

const median = (xs: number[]): number => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((p, q) => p - q);
  return s[Math.floor(s.length / 2)]!;
};

const quantile = (xs: number[], q: number): number => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((p, q2) => p - q2);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * (s.length - 1))))]!;
};

/** 2단 편집이면 두 단을 가르는 x 위치를, 아니면 null 을 돌려준다. */
export function findColumnSplit(runs: TextRun[], pageWidth: number): number | null {
  // 제목·초록처럼 전체 폭으로 쓴 조각은 판정에서 뺀다. 2단 논문 첫 쪽은 이런 글이 많아 함께 세면 2단을 못 알아본다.
  const body = runs.filter((r) => r.str.trim().length > 0 && r.w < pageWidth * 0.5);
  const total = body.reduce((n, r) => n + r.str.length, 0);
  if (total < 200) return null;
  let best: { s: number; crossing: number } | null = null;
  for (let s = pageWidth * 0.35; s <= pageWidth * 0.65; s += pageWidth / 100) {
    let crossing = 0;
    for (const r of body) if (r.x < s - 1 && r.x + r.w > s + 1) crossing += r.str.length;
    if (!best || crossing < best.crossing) best = { s, crossing };
  }
  if (!best || best.crossing / total > 0.12) return null;
  const left = body.filter((r) => r.x + r.w <= best!.s + 1).reduce((n, r) => n + r.str.length, 0);
  const right = body.filter((r) => r.x >= best!.s - 1).reduce((n, r) => n + r.str.length, 0);
  // 양쪽 모두 글이 충분해야 2단이다(오른쪽에 그림 캡션 몇 줄만 있는 1단 페이지를 거른다).
  if (left / total < 0.2 || right / total < 0.2) return null;
  // 왼쪽 단의 줄들이 실제로 분할선 근처까지 차 있어야 한다. 1단 본문의 줄 사이 빈칸을 분할선으로 오인하지 않기 위해서다.
  const leftEnds = body.filter((r) => r.x + r.w <= best!.s + 1).map((r) => r.x + r.w);
  if (quantile(leftEnds, 0.9) < best.s - pageWidth * 0.12) return null;
  return best.s;
}

function joinRuns(runs: TextRun[]): string {
  let out = '';
  let prev: TextRun | null = null;
  for (const r of runs) {
    if (prev) {
      const gap = r.x - (prev.x + prev.w);
      const needSpace = gap > 0.15 * Math.min(prev.size, r.size) && !/\s$/.test(out) && !/^\s/.test(r.str);
      if (needSpace) out += ' ';
    }
    out += r.str;
    prev = r;
  }
  return out.replace(/\s+/g, ' ').trim();
}

function buildLines(runs: TextRun[], region: Region): Line[] {
  const sorted = [...runs].sort((p, q) => p.y - q.y || p.x - q.x);
  const groups: TextRun[][] = [];
  for (const r of sorted) {
    const g = groups[groups.length - 1];
    const ref = g?.[0];
    if (g && ref && Math.abs(r.y - ref.y) <= 0.45 * Math.min(ref.size, r.size)) g.push(r);
    else groups.push([r]);
  }
  return groups
    .map((g) => {
      const rs = [...g].sort((p, q) => p.x - q.x);
      const fonts = new Map<string, number>();
      for (const r of rs) fonts.set(r.font ?? '', (fonts.get(r.font ?? '') ?? 0) + r.str.length);
      const font = [...fonts.entries()].sort((p, q) => q[1] - p[1])[0]?.[0] ?? '';
      return {
        runs: rs,
        x0: Math.min(...rs.map((r) => r.x)),
        x1: Math.max(...rs.map((r) => r.x + r.w)),
        y: median(rs.map((r) => r.y)),
        size: median(rs.filter((r) => r.str.trim()).map((r) => r.size)) || rs[0]!.size,
        font,
        text: joinRuns(rs),
        region,
      } satisfies Line;
    })
    .filter((l) => l.text.length > 0);
}

/** 읽는 순서대로 줄을 늘어놓는다. 2단이면 전체 폭 줄(제목 등)을 경계로 띠를 나누고, 띠마다 왼쪽 단 다음 오른쪽 단을 읽는다. */
export function orderLines(runs: TextRun[], pageWidth: number): Line[] {
  const split = findColumnSplit(runs, pageWidth);
  if (split === null) return buildLines(runs, 'full');

  const crossing = (r: TextRun) => r.x < split - 1 && r.x + r.w > split + 1;
  const fullRuns = runs.filter(crossing);
  let full = buildLines(fullRuns, 'full');
  // 전체 폭 줄과 같은 높이에 있는 조각은 그 줄에 붙인다(가운데를 지나지 않는 제목 조각).
  const rest: TextRun[] = [];
  for (const r of runs) {
    if (crossing(r)) continue;
    const host = full.find((l) => Math.abs(l.y - r.y) <= 0.45 * Math.min(l.size, r.size));
    if (host) host.runs.push(r);
    else rest.push(r);
  }
  full = full.map((l) => {
    const rs = [...l.runs].sort((p, q) => p.x - q.x);
    return { ...l, runs: rs, x0: Math.min(...rs.map((r) => r.x)), x1: Math.max(...rs.map((r) => r.x + r.w)), text: joinRuns(rs) };
  });
  const left = buildLines(rest.filter((r) => r.x + r.w / 2 < split), 'left');
  const right = buildLines(rest.filter((r) => r.x + r.w / 2 >= split), 'right');

  const out: Line[] = [];
  const fullSorted = [...full].sort((p, q) => p.y - q.y);
  let top = -Infinity;
  const emitBand = (bottom: number) => {
    out.push(...left.filter((l) => l.y > top && l.y <= bottom));
    out.push(...right.filter((l) => l.y > top && l.y <= bottom));
  };
  for (const f of fullSorted) {
    emitBand(f.y);
    out.push(f);
    top = f.y;
  }
  emitBand(Infinity);
  return out;
}

const HEADING_RE = /^(\d+(\.\d+)*\.?|[A-Z]\.?|[IVX]+\.)\s+\S/;
const SENTENCE_END_RE = /[.!?:;)\]"'”’]$/;

/** 페이지 하나의 글자 조각을 문단으로 묶는다. */
export function buildParagraphs(runs: TextRun[], pageWidth: number, pageIndex: number): PdfParagraph[] {
  const lines = orderLines(runs, pageWidth);
  if (lines.length === 0) return [];

  // 본문 글자 크기: 글자 수로 가중한 중앙값
  const sizes: number[] = [];
  for (const l of lines) for (let i = 0; i < Math.min(l.text.length, 200); i++) sizes.push(l.size);
  const bodySize = median(sizes);

  // 영역별 왼쪽·오른쪽 끝과 줄 간격
  const edges = new Map<Region, { left: number; right: number; spacing: number }>();
  for (const region of ['full', 'left', 'right'] as const) {
    const ls = lines.filter((l) => l.region === region && Math.abs(l.size - bodySize) < 0.15 * bodySize);
    if (ls.length === 0) continue;
    const gaps: number[] = [];
    const byY = [...ls].sort((p, q) => p.y - q.y);
    for (let i = 1; i < byY.length; i++) {
      const dy = byY[i]!.y - byY[i - 1]!.y;
      if (dy > 0.5 * bodySize && dy < 2.5 * bodySize) gaps.push(dy);
    }
    edges.set(region, {
      left: quantile(ls.map((l) => l.x0), 0.1),
      right: quantile(ls.map((l) => l.x1), 0.9),
      spacing: median(gaps) || 1.2 * bodySize,
    });
  }

  const groups: Line[][] = [];
  let cur: Line[] = [];
  for (const line of lines) {
    const prev = cur[cur.length - 1];
    if (prev && !startsNewParagraph(prev, line, edges.get(line.region), bodySize)) cur.push(line);
    else {
      if (cur.length) groups.push(cur);
      cur = [line];
    }
  }
  if (cur.length) groups.push(cur);

  const out: PdfParagraph[] = [];
  for (const g of groups) {
    const text = joinLines(g);
    if (!isTranslatable(text)) continue;
    const size = median(g.map((l) => l.size));
    const heading =
      g.length <= 2 &&
      text.length < 120 &&
      (size > bodySize * 1.15 || (HEADING_RE.test(text) && !SENTENCE_END_RE.test(text)));
    const x = Math.min(...g.map((l) => l.x0));
    const y = Math.min(...g.map((l) => l.y - l.size));
    const x1 = Math.max(...g.map((l) => l.x1));
    const y1 = Math.max(...g.map((l) => l.y + 0.3 * l.size));
    out.push({ id: `p${pageIndex}-${out.length}`, text, kind: heading ? 'heading' : 'body', box: { x, y, w: x1 - x, h: y1 - y } });
  }
  return out;
}

function startsNewParagraph(prev: Line, line: Line, edge: { left: number; right: number; spacing: number } | undefined, bodySize: number): boolean {
  if (prev.region !== line.region) return true;
  const dy = line.y - prev.y;
  if (dy <= 0) return true; // 단이 바뀌어 위로 올라감
  const spacing = edge?.spacing ?? 1.2 * bodySize;
  if (dy > spacing * 1.45) return true;
  if (Math.abs(line.size - prev.size) > 0.15 * Math.max(line.size, prev.size)) return true;
  if (!edge) return false;
  const width = edge.right - edge.left;
  const prevShort = prev.x1 < edge.right - 2.5 * prev.size;
  // 첫 줄 들여쓰기(LaTeX 기본 1.5em 안팎). 아주 크게 들여 쓴 줄은 가운데 정렬·수식일 수 있어 따로 본다.
  const indent = line.x0 - edge.left;
  if (indent > 0.7 * line.size && indent < 4 * line.size && prev.x0 - edge.left < 0.5 * line.size) return true;
  // 앞 줄이 문장 끝에서 일찍 끝났다.
  if (prevShort && SENTENCE_END_RE.test(prev.text)) return true;
  // 번호 붙은 짧은 제목 줄(예: "3.1 Retrieval")
  if (prevShort && prev.x1 - prev.x0 < 0.7 * width && HEADING_RE.test(prev.text) && !SENTENCE_END_RE.test(prev.text)) return true;
  // 글꼴이 바뀌는 짧은 줄(굵은 소제목)
  if (prevShort && prev.font !== line.font && prev.text.length < 80) return true;
  return false;
}

function joinLines(lines: Line[]): string {
  let out = '';
  for (const l of lines) {
    if (!out) {
      out = l.text;
      continue;
    }
    // 줄 끝 하이픈으로 끊긴 단어("process-" + "ing")는 붙인다. 뒤가 대문자·숫자면 원래 하이픈("GPT-" + "4")으로 보고 남긴다.
    if (/\p{L}-$/u.test(out) && /^\p{Ll}/u.test(l.text)) out = out.slice(0, -1) + l.text;
    else if (/-$/.test(out)) out += l.text;
    else out += ' ' + l.text;
  }
  return out.replace(/\s+/g, ' ').trim();
}

/** 번역할 가치가 있는 글인지: 쪽 번호·수식·기호 줄을 거른다. */
export function isTranslatable(text: string): boolean {
  const letters = (text.match(/\p{L}/gu) ?? []).length;
  if (letters < 2) return false;
  if (text.length < 80 && letters / text.length < 0.4) return false;
  // 한 글자짜리 기호 나열(수식에서 흔함): 낱자 단어가 대부분이면 거른다.
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length >= 4 && words.filter((w) => w.length === 1).length / words.length > 0.6) return false;
  return true;
}
