// 블록 스캐너(설계서 §5.1). 번역 대상 문단을 수집하고 각 문단에 id 를 붙인다.
import type { TranslateScope } from '@/shared/settings';
import { protect } from './markup';

export interface ScannedBlock {
  id: string;
  element: Element;
  text: string;
  slots: Element[];
}

export const ATTR_ID = 'data-llmt-id';
export const ATTR_ROLE = 'data-llmt-role';
export const ATTR_WRAP = 'data-llmt-wrap';

const SKIP_TAGS = new Set([
  'script', 'style', 'noscript', 'template', 'head', 'title', 'meta', 'link',
  'textarea', 'input', 'select', 'button', 'option',
  'pre', 'code', 'kbd', 'samp', 'svg', 'math', 'iframe', 'canvas', 'video', 'audio', 'object', 'embed',
]);

const CHROME_TAGS = new Set(['nav', 'header', 'footer', 'aside']);

const BLOCK_TAGS = new Set([
  'p', 'div', 'section', 'article', 'aside', 'nav', 'header', 'footer', 'main',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'menu',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption',
  'blockquote', 'figure', 'figcaption', 'form', 'fieldset', 'legend', 'details', 'summary',
  'address', 'hr', 'pre', 'body', 'html', 'center',
]);
const BLOCK_SELECTOR = [...BLOCK_TAGS].join(',');

let counter = 0;
export function nextId(): string {
  counter += 1;
  return `b${counter}`;
}

function tag(el: Element): string {
  return el.tagName.toLowerCase();
}

function isHidden(el: Element): boolean {
  if (el.getAttribute('aria-hidden') === 'true') return true;
  if (el instanceof HTMLElement && el.hidden) return true;
  const cs = el.ownerDocument.defaultView?.getComputedStyle(el);
  // display: contents 인 요소는 자기 상자 없이 자식만 그린다. checkVisibility() 는 이런 요소에 false 를 돌려주지만
  // 자식은 보이므로 숨김으로 보지 않는다(예: claude.com 글 본문을 감싼 래퍼). 자식은 각자 다시 판별된다.
  if (cs?.display === 'contents') return false;
  const anyEl = el as Element & { checkVisibility?: () => boolean };
  if (typeof anyEl.checkVisibility === 'function') return !anyEl.checkVisibility();
  if (!cs) return false;
  return cs.display === 'none' || cs.visibility === 'hidden';
}

/** 본문 번역에서 뺄 사이트 공통 영역(메뉴·사이드바·머리말·꼬리말). */
function isPageChrome(el: Element): boolean {
  const t = tag(el);
  if (el.getAttribute('role') === 'navigation') return true;
  if (!CHROME_TAGS.has(t)) return false;
  // article·main·section 안의 header 는 사이트 머리말이 아니라 그 글의 제목·요약이다(HTML 명세의 banner 규칙과 같다).
  // 예: claude.com 글 페이지는 제목과 첫 요약 문단이 article > header 안에 있다.
  if (t === 'header') return !el.parentElement?.closest('article, main, [role="main"], section');
  return true;
}

function letterCount(s: string): number {
  return (s.match(/\p{L}/gu) ?? []).length;
}

/** 대상 언어로 이미 쓰인 문단이면 건너뛴다(한국어·일본어·중국어만 판별, 나머지는 모델이 그대로 돌려준다). */
export function looksLikeTarget(text: string, lang: string): boolean {
  const letters = letterCount(text);
  if (letters === 0) return false;
  const count = (re: RegExp) => (text.match(re) ?? []).length;
  if (lang === 'ko') return count(/\p{Script=Hangul}/gu) / letters >= 0.7;
  if (lang === 'ja') {
    const kana = count(/\p{Script=Hiragana}|\p{Script=Katakana}/gu);
    return kana > 0 && (kana + count(/\p{Script=Han}/gu)) / letters >= 0.7;
  }
  if (lang === 'zh') return count(/\p{Script=Han}/gu) / letters >= 0.7 && count(/\p{Script=Hiragana}|\p{Script=Katakana}/gu) === 0;
  return false;
}

export function findRoot(scope: TranslateScope, doc: Document = document): Element {
  if (scope === 'full') return doc.body;
  return doc.querySelector('article, main, [role="main"]') ?? doc.body;
}

export interface ScanOptions {
  scope: TranslateScope;
  targetLang: string;
  root?: Element;
  /** 사이트 규칙의 포함 선택자. 있으면 root 대신 이 선택자에 맞는 요소들을 뿌리로 쓴다. */
  include?: string[];
  /** 사이트 규칙의 제외 선택자. 맞는 요소와 그 안은 건너뛴다. */
  exclude?: string[];
}

export function collectBlocks(opts: ScanOptions): ScannedBlock[] {
  const out: ScannedBlock[] = [];
  const base = opts.root ?? findRoot(opts.scope);
  const includeSel = (opts.include ?? []).join(',');
  let roots: Element[] = [base];
  if (includeSel) {
    const matched = Array.from(base.querySelectorAll(includeSel));
    if (safeMatches(base, includeSel)) matched.unshift(base);
    // 포함 선택자가 주어졌는데 이 뿌리 아래에 하나도 없으면 번역할 것이 없다.
    roots = matched;
  }
  for (const r of roots) visit(r, opts, out, true);
  return out;
}

function safeMatches(el: Element, selector: string): boolean {
  try {
    return el.matches(selector);
  } catch {
    return false;
  }
}

function isExcluded(el: Element, opts: ScanOptions): boolean {
  const sel = (opts.exclude ?? []).join(',');
  return sel ? safeMatches(el, sel) : false;
}

function visit(el: Element, opts: ScanOptions, out: ScannedBlock[], isRoot: boolean) {
  const t = tag(el);
  if (SKIP_TAGS.has(t)) return;
  if (el.hasAttribute(ATTR_ROLE) || el.hasAttribute(ATTR_ID)) return;
  if (el.classList.contains('llmt-ui')) return;
  if (isExcluded(el, opts)) return;
  if (el instanceof HTMLElement && el.isContentEditable) return;
  if (!isRoot && opts.scope === 'main' && isPageChrome(el)) return;
  if (!isRoot && isHidden(el)) return;

  if (!el.querySelector(BLOCK_SELECTOR)) {
    pushCandidate(el, opts, out);
    return;
  }

  // 블록 자식과 직접 텍스트가 섞인 요소: 인라인 연속 구간을 span 으로 감싸 하나의 블록으로 만든다.
  const children = Array.from(el.childNodes);
  let run: Node[] = [];
  const flush = () => {
    if (run.length === 0) return;
    const text = run.map((n) => n.textContent ?? '').join('');
    if (letterCount(text) >= 2) {
      const wrap = el.ownerDocument.createElement('span');
      wrap.setAttribute(ATTR_WRAP, '1');
      el.insertBefore(wrap, run[0] ?? null);
      run.forEach((n) => wrap.appendChild(n));
      pushCandidate(wrap, opts, out);
    }
    run = [];
  };
  for (const child of children) {
    if (child.nodeType === Node.ELEMENT_NODE) {
      const c = child as Element;
      if (BLOCK_TAGS.has(tag(c)) || c.querySelector(BLOCK_SELECTOR)) {
        flush();
        visit(c, opts, out, false);
        continue;
      }
      run.push(c);
    } else if (child.nodeType === Node.TEXT_NODE) {
      run.push(child);
    }
  }
  flush();
}

function pushCandidate(el: Element, opts: ScanOptions, out: ScannedBlock[]) {
  const raw = el.textContent ?? '';
  if (letterCount(raw) < 2) return;
  if (looksLikeTarget(raw, opts.targetLang)) return;
  const { text, slots } = protect(el);
  if (letterCount(text) < 2) return;
  const id = nextId();
  el.setAttribute(ATTR_ID, id);
  out.push({ id, element: el, text, slots });
}
