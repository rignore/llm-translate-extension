// 선택 영역 설명에 함께 보낼 문맥을 웹 페이지에서 모은다.
// 선택한 글만 보내면 사전 뜻만 돌아오므로, 그 글이 든 문단·같은 문단의 다른 언어판·가까운 제목을 붙인다.
import type { ExplainContext } from '@/shared/explain';

const BLOCK = 'p, li, td, th, dd, dt, blockquote, figcaption, h1, h2, h3, h4, h5, h6, pre';
const HEADINGS = 'h1, h2, h3, h4';

/** 확장이 넣은 노드(번역문·실패 표시·떠 있는 UI)를 뺀 글자만. */
function cleanText(el: Element): string {
  const clone = el.cloneNode(true) as Element;
  clone.querySelectorAll('[data-llmt-role="translation"], [data-llmt-role="failed"], [data-llmt-role="ui"], .llmt-ui').forEach((n) => n.remove());
  return (clone.textContent ?? '').replace(/\s+/g, ' ').trim();
}

export function selectionContext(doc: Document = document): ExplainContext {
  const ctx: ExplainContext = { pageTitle: doc.title };
  const sel = doc.getSelection();
  if (!sel || sel.rangeCount === 0) return ctx;
  const node = sel.getRangeAt(0).commonAncestorContainer;
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  if (!el) return ctx;

  let anchor: Element | null = null;
  const translation = el.closest('[data-llmt-role="translation"]');
  if (translation) {
    // 번역문을 골랐다: 번역문이 문단, 원문 블록이 다른 언어판
    ctx.paragraph = (translation.textContent ?? '').replace(/\s+/g, ' ').trim();
    const id = translation.getAttribute('data-llmt-for');
    const original = id ? doc.querySelector(`[data-llmt-id="${CSS.escape(id)}"]`) : null;
    if (original) ctx.counterpart = cleanText(original);
    anchor = original ?? translation;
  } else {
    const block = el.closest(BLOCK) ?? el;
    ctx.paragraph = cleanText(block);
    // 원문을 골랐고 번역이 붙어 있으면 그 번역이 다른 언어판
    const owner = el.closest('[data-llmt-id]');
    const id = owner?.getAttribute('data-llmt-id');
    const tr = id ? doc.querySelector(`[data-llmt-role="translation"][data-llmt-for="${CSS.escape(id)}"]`) : null;
    if (tr) ctx.counterpart = (tr.textContent ?? '').replace(/\s+/g, ' ').trim();
    anchor = block;
  }
  ctx.section = nearestHeading(anchor, doc);
  return ctx;
}

/** 문서 순서에서 anchor 바로 앞에 있는 제목. 확장이 넣은 번역 제목은 건너뛴다. */
function nearestHeading(anchor: Element, doc: Document): string | undefined {
  let found: Element | null = null;
  for (const h of doc.querySelectorAll(HEADINGS)) {
    if (h.closest('[data-llmt-role]')) continue;
    if (h === anchor || h.contains(anchor)) {
      found = h;
      break;
    }
    if (h.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING) found = h;
    else break;
  }
  return found ? cleanText(found) : undefined;
}
