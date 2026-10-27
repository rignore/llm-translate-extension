// 번호 태그 규약. 콘텐츠 스크립트(치환·복원)와 서비스 워커(검증)가 같은 규칙을 쓴다.
//   <n>…</n>  : 번역할 내용을 가진 인라인 요소(링크·강조 등)
//   <n/>      : 통째로 보존하는 요소(코드·이미지·줄바꿈 등)

export const TAG_RE = /<(\d+)(\/?)>|<\/(\d+)>/g;

export type TagToken =
  | { kind: 'open'; n: number }
  | { kind: 'close'; n: number }
  | { kind: 'self'; n: number }
  | { kind: 'text'; value: string };

export function tokenize(text: string): TagToken[] {
  const out: TagToken[] = [];
  let last = 0;
  for (const m of text.matchAll(TAG_RE)) {
    const idx = m.index ?? 0;
    if (idx > last) out.push({ kind: 'text', value: text.slice(last, idx) });
    if (m[3] !== undefined) out.push({ kind: 'close', n: Number(m[3]) });
    else if (m[2] === '/') out.push({ kind: 'self', n: Number(m[1]) });
    else out.push({ kind: 'open', n: Number(m[1]) });
    last = idx + m[0].length;
  }
  if (last < text.length) out.push({ kind: 'text', value: text.slice(last) });
  return out;
}

/** 태그만 뽑아 정렬한 서명. 원문과 번역문의 서명이 같으면 태그가 보존된 것이다. */
export function tagSignature(text: string): string {
  const tags: string[] = [];
  for (const t of tokenize(text)) {
    if (t.kind === 'open') tags.push(`<${t.n}>`);
    else if (t.kind === 'close') tags.push(`</${t.n}>`);
    else if (t.kind === 'self') tags.push(`<${t.n}/>`);
  }
  return tags.sort().join('');
}

/** 여닫는 태그가 짝이 맞고 중첩이 올바른지. */
export function isWellFormed(text: string): boolean {
  const stack: number[] = [];
  for (const t of tokenize(text)) {
    if (t.kind === 'open') stack.push(t.n);
    else if (t.kind === 'close') {
      if (stack.pop() !== t.n) return false;
    }
  }
  return stack.length === 0;
}

export function escapeText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
}

export function unescapeText(s: string): string {
  return s.replace(/&lt;/g, '<').replace(/&amp;/g, '&');
}
