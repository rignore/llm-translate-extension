// 페이지 위 떠 있는 진행 표시(설계서 §5.7). Shadow DOM 안에 두어 사이트 CSS 와 섞이지 않는다.
import type { DisplayMode } from '@/shared/settings';

export interface PillState {
  total: number;
  done: number;
  failed: number;
  inFlight: number;
  cached: number;
  mode: DisplayMode;
}

export interface PillHandlers {
  onRestore: () => void;
  onToggleMode: () => void;
}

export class ProgressPill {
  private host: HTMLElement;
  private text: HTMLElement;
  private modeBtn: HTMLButtonElement;

  constructor(private handlers: PillHandlers, doc: Document = document) {
    this.host = doc.createElement('div');
    this.host.className = 'llmt-ui';
    this.host.setAttribute('data-llmt-role', 'ui');
    const shadow = this.host.attachShadow({ mode: 'open' });
    const dark = isDarkBackground(doc);
    shadow.innerHTML = `
      <style>
        :host { all: initial; }
        .pill {
          position: fixed; right: 16px; bottom: 16px; z-index: 2147483646;
          display: flex; align-items: center; gap: 8px;
          padding: 8px 12px; border-radius: 999px;
          background: ${dark ? '#2b2b2b' : '#ffffff'}; color: ${dark ? '#ededed' : '#1a1a1a'};
          border: 1px solid ${dark ? '#444' : '#ddd'}; box-shadow: 0 2px 10px rgba(0,0,0,.18);
          font: 12px/1 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
        }
        button { all: unset; cursor: pointer; padding: 4px 8px; border-radius: 6px; border: 1px solid ${dark ? '#555' : '#ccc'}; }
        button:hover { background: ${dark ? '#3a3a3a' : '#f2f2f2'}; }
        .text { white-space: nowrap; }
      </style>
      <div class="pill">
        <span class="text"></span>
        <button class="mode"></button>
        <button class="restore">원문 보기</button>
      </div>`;
    this.text = shadow.querySelector('.text')!;
    this.modeBtn = shadow.querySelector('.mode')!;
    this.modeBtn.addEventListener('click', () => handlers.onToggleMode());
    shadow.querySelector('.restore')!.addEventListener('click', () => handlers.onRestore());
    doc.documentElement.appendChild(this.host);
  }

  update(s: PillState) {
    const pending = s.total - s.done - s.failed;
    const base = pending > 0 ? `번역 중 ${s.done}/${s.total}` : `번역 완료 ${s.done}`;
    const extra = [s.failed > 0 ? `실패 ${s.failed}` : '', s.cached > 0 ? `캐시 ${s.cached}` : ''].filter(Boolean);
    this.text.textContent = [base, ...extra].join(' · ');
    this.modeBtn.textContent = s.mode === 'bilingual' ? '번역문만' : '병기';
  }

  remove() {
    this.host.remove();
  }
}

function isDarkBackground(doc: Document): boolean {
  const view = doc.defaultView;
  if (!view) return false;
  const bg = view.getComputedStyle(doc.body).backgroundColor;
  const m = bg.match(/\d+/g);
  if (!m || m.length < 3) return false;
  const [r = 255, g = 255, b = 255] = m.map(Number);
  if (m.length === 4 && Number(m[3]) === 0) return false;
  return (r * 299 + g * 587 + b * 114) / 1000 < 128;
}

// ---------- 선택 영역 번역·설명(설계서 §5.8) ----------

export interface SelectionHandlers {
  /** 없으면 「번역」 버튼을 숨긴다(PDF 뷰어처럼 이미 번역이 보이는 화면). */
  onTranslate?: (text: string) => void;
  onExplain?: (text: string) => void;
}

/** 드래그한 텍스트 끝에 뜨는 작은 버튼(번역·설명)과, 결과를 보여 주는 떠 있는 카드. */
export class SelectionUI {
  private host: HTMLElement;
  private shadow: ShadowRoot;
  private bar: HTMLElement;
  private card: HTMLElement;
  private cardBody: HTMLElement;
  private cardStatus: HTMLElement;
  /** 선택이 끝난 화면 좌표. 카드 크기가 정해진 뒤 화면 안으로 다시 맞출 때 쓴다. */
  private anchor = { x: 0, y: 0 };

  constructor(handlers: SelectionHandlers, private doc: Document = document) {
    this.host = doc.createElement('div');
    this.host.className = 'llmt-ui';
    this.host.setAttribute('data-llmt-role', 'ui');
    this.shadow = this.host.attachShadow({ mode: 'open' });
    const dark = isDarkBackground(doc);
    const bg = dark ? '#2b2b2b' : '#ffffff';
    const fg = dark ? '#ededed' : '#1a1a1a';
    const border = dark ? '#444' : '#ddd';
    const muted = dark ? '#aaa' : '#666';
    this.shadow.innerHTML = `
      <style>
        :host { all: initial; }
        .bar { position: absolute; z-index: 2147483646; display: none; gap: 4px; }
        .bar button { all: unset; padding: 4px 8px; border-radius: 6px;
               background: ${bg}; color: ${fg}; border: 1px solid ${border}; box-shadow: 0 2px 8px rgba(0,0,0,.18);
               font: 12px/1 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; cursor: pointer; }
        .bar button:hover { border-color: ${dark ? '#777' : '#999'}; }
        .card { position: absolute; z-index: 2147483646; display: none; max-width: min(440px, calc(100vw - 16px)); min-width: 220px; max-height: 70vh; overflow: auto; box-sizing: border-box;
                padding: 10px 12px; border-radius: 8px; background: ${bg}; color: ${fg}; border: 1px solid ${border};
                box-shadow: 0 4px 16px rgba(0,0,0,.2); font: 14px/1.55 -apple-system, BlinkMacSystemFont, 'Apple SD Gothic Neo', 'Segoe UI', sans-serif; }
        .card .head { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 6px; font-size: 11px; color: ${muted}; }
        .card .head button { all: unset; cursor: pointer; padding: 2px 6px; border-radius: 4px; border: 1px solid ${border}; font-size: 11px; }
        .card .body { white-space: pre-wrap; word-break: break-word; }
        .card .sec + .sec { margin-top: 8px; }
        .card .label { display: block; font-size: 11px; font-weight: 600; color: ${muted}; margin-bottom: 2px; }
      </style>
      <div class="bar">
        <button class="translate" type="button">번역</button>
        <button class="explain" type="button">설명</button>
      </div>
      <div class="card" role="dialog">
        <div class="head"><span class="status"></span><span><button class="copy">복사</button> <button class="close">닫기</button></span></div>
        <div class="body"></div>
      </div>`;
    this.bar = this.shadow.querySelector('.bar')!;
    this.card = this.shadow.querySelector('.card')!;
    this.cardBody = this.shadow.querySelector('.body')!;
    this.cardStatus = this.shadow.querySelector('.status')!;
    this.shadow.querySelector('.close')!.addEventListener('click', () => this.hideCard());
    this.shadow.querySelector('.copy')!.addEventListener('click', () => {
      void navigator.clipboard?.writeText(this.cardBody.innerText ?? this.cardBody.textContent ?? '');
    });
    const wire = (cls: string, fn: ((text: string) => void) | undefined, status: string) => {
      const btn = this.shadow.querySelector<HTMLButtonElement>(`.${cls}`)!;
      if (!fn) {
        btn.remove();
        return;
      }
      btn.addEventListener('mousedown', (e) => e.preventDefault()); // 선택이 풀리지 않게
      btn.addEventListener('click', () => {
        const text = this.doc.getSelection()?.toString().trim() ?? '';
        this.hideButton();
        if (!text) return;
        this.showCard(status, '');
        fn(text);
      });
    };
    wire('translate', handlers.onTranslate, '번역 중…');
    wire('explain', handlers.onExplain, '설명 중…');
    doc.documentElement.appendChild(this.host);
  }

  /** 선택이 끝난 자리(마우스 좌표 기준)에 버튼을 띄운다. */
  showButtonAt(x: number, y: number) {
    // 새로 선택했으면 이전 카드는 닫는다. 열어 두면 같은 자리에 뜨는 새 버튼을 가린다.
    this.hideCard();
    this.placeAt(x, y);
    this.bar.style.display = 'flex';
  }

  /** 버튼 없이 카드 위치만 현재 선택 영역 끝으로 옮긴다(우클릭 메뉴로 부를 때). */
  placeAtSelection() {
    const sel = this.doc.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const r = sel.getRangeAt(0).getBoundingClientRect();
    this.placeAt(r.right, r.bottom);
  }

  private placeAt(x: number, y: number) {
    const view = this.doc.defaultView!;
    this.anchor = { x, y };
    const left = `${Math.min(x, view.innerWidth - 120) + view.scrollX + 8}px`;
    const top = `${y + view.scrollY + 8}px`;
    this.bar.style.left = left;
    this.bar.style.top = top;
    this.card.style.left = left;
    this.card.style.top = top;
  }

  /** 카드가 창 오른쪽·아래로 넘치면 왼쪽으로 당기고, 아래 자리가 모자라면 선택 위쪽에 띄운다. */
  private fitCard() {
    const view = this.doc.defaultView!;
    const margin = 8;
    // 오른쪽 끝에 붙은 채로 재면 폭이 줄어든다. 왼쪽 끝에 놓고 본래 폭을 잰다.
    this.card.style.left = `${view.scrollX}px`;
    const w = this.card.offsetWidth;
    const h = this.card.offsetHeight;
    const x = Math.max(margin, Math.min(this.anchor.x + margin, view.innerWidth - w - margin));
    let y = this.anchor.y + margin;
    if (y + h > view.innerHeight - margin) {
      const above = this.anchor.y - h - 24; // 선택한 줄을 가리지 않게 한 줄 위로
      y = above >= margin ? above : Math.max(margin, view.innerHeight - h - margin);
    }
    this.card.style.left = `${x + view.scrollX}px`;
    this.card.style.top = `${y + view.scrollY}px`;
  }

  hideButton() {
    this.bar.style.display = 'none';
  }

  showCard(status: string, body: string) {
    this.cardStatus.textContent = status;
    this.cardBody.textContent = body;
    this.card.style.display = 'block';
    this.fitCard();
  }

  /** 설명 결과를 「뜻·이 글에서·예시」 칸으로 나눠 보여 준다. */
  showExplanation(status: string, sections: { label: string; text: string }[]) {
    this.cardStatus.textContent = status;
    this.cardBody.replaceChildren(
      ...sections
        .filter((s) => s.text)
        .map((s) => {
          const sec = this.doc.createElement('div');
          sec.className = 'sec';
          const label = this.doc.createElement('span');
          label.className = 'label';
          label.textContent = s.label;
          sec.append(label, this.doc.createTextNode(s.text));
          return sec;
        }),
    );
    this.card.style.display = 'block';
    this.fitCard();
  }

  hideCard() {
    this.card.style.display = 'none';
  }

  get cardVisible(): boolean {
    return this.card.style.display === 'block';
  }

  remove() {
    this.host.remove();
  }
}

/** 설명 결과를 카드 칸으로. 웹 페이지와 PDF 뷰어가 같이 쓴다. */
export function explanationSections(e: { meaning: string; inContext: string; example?: string }) {
  return [
    { label: '뜻', text: e.meaning },
    { label: '이 글에서', text: e.inContext },
    { label: '예시', text: e.example ?? '' },
  ];
}
