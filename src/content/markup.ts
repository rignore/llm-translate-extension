// 인라인 마크업 보호(설계서 §5.2).
// 문단 안의 링크·강조·코드를 번호 태그로 바꿔 모델에 보내고, 번역문에서 원래 요소로 복원한다.
// 속성(href 등)은 모델에 가지 않으므로 바뀔 수 없다.
import { escapeText, tokenize, unescapeText } from '@/shared/tags';

/** 내용을 번역하지 않고 통째로 보존하는 요소. `<n/>` 로 접는다. */
const ATOMIC_TAGS = new Set([
  'code', 'kbd', 'samp', 'var', 'tt',
  'img', 'picture', 'svg', 'math', 'canvas', 'video', 'audio', 'iframe', 'object', 'embed',
  'br', 'wbr', 'hr',
  'input', 'button', 'select', 'textarea', 'template', 'script', 'style', 'noscript',
  'sup', 'sub',
]);

export interface ProtectedText {
  text: string;
  /** 번호 n 의 원본 요소는 slots[n - 1]. */
  slots: Element[];
}

export function isAtomic(el: Element): boolean {
  return ATOMIC_TAGS.has(el.tagName.toLowerCase());
}

function hasLetters(s: string): boolean {
  return /\p{L}|\p{N}/u.test(s);
}

export function protect(root: Node): ProtectedText {
  const slots: Element[] = [];
  let out = '';
  const walk = (node: Node) => {
    node.childNodes.forEach((child) => {
      if (child.nodeType === Node.TEXT_NODE) {
        out += escapeText(child.nodeValue ?? '');
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as Element;
        if (isAtomic(el) || !hasLetters(el.textContent ?? '')) {
          slots.push(el);
          out += `<${slots.length}/>`;
        } else {
          slots.push(el);
          const n = slots.length;
          out += `<${n}>`;
          walk(el);
          out += `</${n}>`;
        }
      }
    });
  };
  walk(root);
  return { text: out.replace(/\s+/g, ' ').trim(), slots };
}

export type RestoreResult = { ok: true; fragment: DocumentFragment } | { ok: false; error: string };

/** 번역문의 번호 태그를 원본 요소의 복제본으로 되돌린다. 태그가 어긋나면 실패를 돌려준다. */
export function restore(translated: string, slots: Element[], doc: Document = document): RestoreResult {
  const fragment = doc.createDocumentFragment();
  const stack: Node[] = [fragment];
  const used = new Set<number>();
  const top = () => stack[stack.length - 1];

  for (const t of tokenize(translated)) {
    if (t.kind === 'text') {
      top()!.appendChild(doc.createTextNode(unescapeText(t.value)));
      continue;
    }
    const slot = slots[t.n - 1];
    if (!slot) return { ok: false, error: `없는 태그 번호 ${t.n}` };
    if (t.kind === 'self') {
      if (used.has(t.n)) return { ok: false, error: `태그 ${t.n} 중복` };
      used.add(t.n);
      top()!.appendChild(slot.cloneNode(true));
    } else if (t.kind === 'open') {
      if (used.has(t.n)) return { ok: false, error: `태그 ${t.n} 중복` };
      used.add(t.n);
      // 원자 요소를 여닫이로 돌려줬으면 통째 복제로 처리하고 그 안의 텍스트는 버린다.
      const clone = slot.cloneNode(isAtomic(slot)) as Element;
      top()!.appendChild(clone);
      stack.push(isAtomic(slot) ? doc.createDocumentFragment() : clone);
    } else {
      if (stack.length < 2) return { ok: false, error: `닫는 태그 ${t.n} 가 먼저 나옴` };
      const closed = stack.pop() as Element | DocumentFragment;
      const expected = slots[t.n - 1]!;
      if (closed instanceof Element ? closed.tagName !== expected.tagName : !isAtomic(expected)) {
        return { ok: false, error: `태그 ${t.n} 짝 불일치` };
      }
    }
  }
  if (stack.length !== 1) return { ok: false, error: '닫히지 않은 태그' };
  if (used.size !== slots.length) return { ok: false, error: `태그 누락 (${used.size}/${slots.length})` };
  return { ok: true, fragment };
}
