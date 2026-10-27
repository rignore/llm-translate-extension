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

// ---------- 선택 영역 번역(설계서 §5.8) ----------

/** 드래그한 텍스트 끝에 뜨는 작은 버튼과, 번역 결과를 보여 주는 떠 있는 카드. */
export class SelectionUI {
  private host: HTMLElement;
  private shadow: ShadowRoot;
  private button: HTMLButtonElement;
  private card: HTMLElement;
  private cardBody: HTMLElement;
  private cardStatus: HTMLElement;

  constructor(private onTranslate: (text: string) => void, private doc: Document = document) {
    this.host = doc.createElement('div');
    this.host.className = 'llmt-ui';
    this.host.setAttribute('data-llmt-role', 'ui');
    this.shadow = this.host.attachShadow({ mode: 'open' });
    const dark = isDarkBackground(doc);
    const bg = dark ? '#2b2b2b' : '#ffffff';
    const fg = dark ? '#ededed' : '#1a1a1a';
    const border = dark ? '#444' : '#ddd';
    this.shadow.innerHTML = `
      <style>
        :host { all: initial; }
        .btn { position: absolute; z-index: 2147483646; display: none; padding: 4px 8px; border-radius: 6px;
               background: ${bg}; color: ${fg}; border: 1px solid ${border}; box-shadow: 0 2px 8px rgba(0,0,0,.18);
               font: 12px/1 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; cursor: pointer; }
        .card { position: absolute; z-index: 2147483646; display: none; max-width: 420px; min-width: 200px;
                padding: 10px 12px; border-radius: 8px; background: ${bg}; color: ${fg}; border: 1px solid ${border};
                box-shadow: 0 4px 16px rgba(0,0,0,.2); font: 14px/1.5 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; }
        .card .head { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 6px; font-size: 11px; color: ${dark ? '#aaa' : '#666'}; }
        .card button { all: unset; cursor: pointer; padding: 2px 6px; border-radius: 4px; border: 1px solid ${border}; font-size: 11px; }
        .card .body { white-space: pre-wrap; word-break: break-word; }
      </style>
      <button class="btn" type="button">번역</button>
      <div class="card" role="dialog">
        <div class="head"><span class="status">번역 중…</span><span><button class="copy">복사</button> <button class="close">닫기</button></span></div>
        <div class="body"></div>
      </div>`;
    this.button = this.shadow.querySelector('.btn')!;
    this.card = this.shadow.querySelector('.card')!;
    this.cardBody = this.shadow.querySelector('.body')!;
    this.cardStatus = this.shadow.querySelector('.status')!;
    this.shadow.querySelector('.close')!.addEventListener('click', () => this.hideCard());
    this.shadow.querySelector('.copy')!.addEventListener('click', () => {
      void navigator.clipboard?.writeText(this.cardBody.textContent ?? '');
    });
    this.button.addEventListener('mousedown', (e) => e.preventDefault()); // 선택이 풀리지 않게
    this.button.addEventListener('click', () => {
      const text = this.doc.getSelection()?.toString().trim() ?? '';
      this.hideButton();
      if (text) {
        this.showCard('번역 중…', '');
        onTranslate(text);
      }
    });
    doc.documentElement.appendChild(this.host);
  }

  /** 선택이 끝난 자리(마우스 좌표 기준)에 버튼을 띄운다. */
  showButtonAt(x: number, y: number) {
    this.button.style.left = `${x + this.doc.defaultView!.scrollX + 8}px`;
    this.button.style.top = `${y + this.doc.defaultView!.scrollY + 8}px`;
    this.button.style.display = 'block';
    this.card.style.left = this.button.style.left;
    this.card.style.top = this.button.style.top;
  }

  hideButton() {
    this.button.style.display = 'none';
  }

  showCard(status: string, body: string) {
    this.cardStatus.textContent = status;
    this.cardBody.textContent = body;
    this.card.style.display = 'block';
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
