// 렌더러(설계서 §5.7). 번역문을 원문 아래에 끼워 넣고, 번역문만 모드·원문 복구를 처리한다.
import type { DisplayMode, StylePreset } from '@/shared/settings';
import { ATTR_ID, ATTR_ROLE, ATTR_WRAP, type ScannedBlock } from './scanner';

const STYLE_ID = 'llmt-style';
const ATTR_HIDDEN = 'data-llmt-hidden';
const ATTR_FOR = 'data-llmt-for';

/** 번역문을 형제로 붙일 수 없어 안쪽에 넣는 요소. */
const APPEND_INSIDE = new Set(['td', 'th', 'li', 'dt', 'dd', 'caption', 'figcaption', 'summary', 'legend']);

const CUSTOM_STYLE_ID = 'llmt-style-custom';
const ATTR_STYLE = 'data-llmt-style';

// 스타일 프리셋(설계서 §5.7). <html data-llmt-style="…"> 값으로 고른다.
const CSS = `
[${ATTR_ROLE}="translation"] { display: block; margin-top: 0.3em; }
[${ATTR_ROLE}="translation"].llmt-inline { display: block; }
[${ATTR_HIDDEN}] { display: none !important; }
[${ATTR_ROLE}="failed"] { display: inline-block; margin-top: 0.3em; font-size: 0.85em; color: #c0392b; cursor: pointer; text-decoration: underline dotted; }
html[${ATTR_STYLE}="underline"] [${ATTR_ROLE}="translation"] { text-decoration: underline; text-decoration-color: rgba(43, 95, 217, 0.45); text-decoration-thickness: 1px; text-underline-offset: 0.2em; }
html[${ATTR_STYLE}="background"] [${ATTR_ROLE}="translation"] { background: rgba(255, 214, 0, 0.16); border-radius: 3px; padding: 0 0.15em; box-decoration-break: clone; }
html[${ATTR_STYLE}="dim-original"] [${ATTR_ID}]:not(:has(> [${ATTR_ROLE}="translation"])):has(+ [${ATTR_ROLE}="translation"]) { opacity: 0.55; }
html[${ATTR_STYLE}="dim-original"] [${ATTR_ROLE}="original"] { opacity: 0.55; }
`;

export function ensureStyles(doc: Document = document, preset: StylePreset = 'default', customCss = '') {
  if (!doc.getElementById(STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    doc.head.appendChild(style);
  }
  doc.documentElement.setAttribute(ATTR_STYLE, preset);
  let custom = doc.getElementById(CUSTOM_STYLE_ID);
  if (preset === 'custom' && customCss.trim()) {
    if (!custom) {
      custom = doc.createElement('style');
      custom.id = CUSTOM_STYLE_ID;
      doc.head.appendChild(custom);
    }
    custom.textContent = customCss;
  } else {
    custom?.remove();
  }
}

function appendsInside(el: Element): boolean {
  return APPEND_INSIDE.has(el.tagName.toLowerCase());
}

/** 번역문 노드를 만든다. 원문 요소의 class 를 물려받아 사이트 스타일과 어울리게 한다. */
export function renderTranslation(block: ScannedBlock, fragment: DocumentFragment, mode: DisplayMode) {
  const el = block.element;
  const doc = el.ownerDocument;
  removeRendered(block.id, doc);

  let holder: HTMLElement;
  if (appendsInside(el)) {
    // 원문 자식들을 span 으로 감싸 두어야 번역문만 모드에서 원문만 숨길 수 있다.
    let original = el.querySelector(`:scope > span[${ATTR_ROLE}="original"]`);
    if (!original) {
      original = doc.createElement('span');
      original.setAttribute(ATTR_ROLE, 'original');
      while (el.firstChild) original.appendChild(el.firstChild);
      el.appendChild(original);
    }
    holder = doc.createElement('div');
    el.appendChild(holder);
  } else if (el.hasAttribute(ATTR_WRAP) || isInline(el)) {
    holder = doc.createElement('span');
    holder.classList.add('llmt-inline');
    el.after(holder);
  } else {
    holder = doc.createElement(el.tagName.toLowerCase());
    if (el.className && typeof el.className === 'string') holder.className = el.className;
    el.after(holder);
  }
  holder.setAttribute(ATTR_ROLE, 'translation');
  holder.setAttribute(ATTR_FOR, block.id);
  holder.appendChild(fragment);
  applyMode(block, mode);
}

export function renderFailure(block: ScannedBlock, reason: string, onRetry: () => void) {
  const el = block.element;
  const doc = el.ownerDocument;
  removeRendered(block.id, doc);
  const marker = doc.createElement('span');
  marker.setAttribute(ATTR_ROLE, 'failed');
  marker.setAttribute(ATTR_FOR, block.id);
  marker.textContent = `번역 실패 · 다시 시도`;
  marker.title = reason;
  marker.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    onRetry();
  });
  if (appendsInside(el)) el.appendChild(marker);
  else el.after(marker);
}

export function applyMode(block: ScannedBlock, mode: DisplayMode) {
  const el = block.element;
  const hasTranslation = !!el.ownerDocument.querySelector(`[${ATTR_ROLE}="translation"][${ATTR_FOR}="${block.id}"]`);
  const hide = mode === 'translation-only' && hasTranslation;
  const target = appendsInside(el) ? el.querySelector(`:scope > span[${ATTR_ROLE}="original"]`) : el;
  if (!target) return;
  if (hide) target.setAttribute(ATTR_HIDDEN, '1');
  else target.removeAttribute(ATTR_HIDDEN);
}

export function removeRendered(id: string, doc: Document = document) {
  doc.querySelectorAll(`[${ATTR_FOR}="${id}"]`).forEach((n) => n.remove());
}

/** 번역 흔적을 모두 지운다. 감싼 span 과 id 표시도 풀어 다음 번역이 처음부터 스캔하게 한다. */
export function restoreAll(doc: Document = document) {
  doc.documentElement.removeAttribute(ATTR_STYLE);
  doc.querySelectorAll(`[${ATTR_ROLE}="translation"], [${ATTR_ROLE}="failed"]`).forEach((n) => n.remove());
  doc.querySelectorAll(`[${ATTR_HIDDEN}]`).forEach((n) => n.removeAttribute(ATTR_HIDDEN));
  doc.querySelectorAll(`span[${ATTR_ROLE}="original"]`).forEach((n) => unwrap(n));
  doc.querySelectorAll(`[${ATTR_ID}]`).forEach((n) => n.removeAttribute(ATTR_ID));
  doc.querySelectorAll(`span[${ATTR_WRAP}]`).forEach((n) => unwrap(n));
}

function unwrap(el: Element) {
  const parent = el.parentNode;
  if (!parent) return;
  while (el.firstChild) parent.insertBefore(el.firstChild, el);
  el.remove();
}

function isInline(el: Element): boolean {
  const view = el.ownerDocument.defaultView;
  if (!view) return false;
  const display = view.getComputedStyle(el).display;
  return display === 'inline' || display === 'inline-block';
}
