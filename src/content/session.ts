// 번역 세션(설계서 §4.2). 한 페이지의 번역 상태를 들고 스캐너·관찰자·렌더러·포트를 잇는다.
import {
  PORT_NAME,
  type PageStatus,
  type PortMessageFromContent,
  type PortMessageFromWorker,
  type TranslateBlock,
} from '@/shared/messages';
import type { DisplayMode, StylePreset, TranslateScope } from '@/shared/settings';
import type { SiteRule } from '@/shared/site-rules';
import { restore } from './markup';
import { applyMode, ensureStyles, renderFailure, renderTranslation, restoreAll } from './renderer';
import { ATTR_ROLE, collectBlocks, findRoot, type ScannedBlock } from './scanner';
import { ProgressPill, SelectionUI, explanationSections } from './ui';
import { selectionContext } from './context';
import { send } from '@/shared/messages';

type BlockState = 'pending' | 'sent' | 'done' | 'failed';

const KEEPALIVE_MS = 20_000; // 워커는 30초 유휴면 종료된다(설계서 §3)
const FLUSH_MS = 120;
// 다시 보내기는 서비스 워커와의 연결이 끊겼을 때(워커 종료) 바로 한다. 느린 응답은 기다린다.
// 예전에는 90초가 지나면 무조건 다시 보내, 큰 배치가 느릴 때 같은 문단을 중복으로 보내 브리지를 더 막히게 했다.
// 아래 값은 연결은 살아 있는데 응답이 사라진 경우를 위한 마지막 안전장치다(브리지 제한 180초 × 재시도 4회보다 길게).
const STALE_RESEND_MS = 15 * 60_000;
const RECONNECT_DELAY_MS = 500;
const VIEWPORT_MARGIN = '800px 0px';
const HOVER_THROTTLE_MS = 120;
const SELECTION_PREFIX = 'sel-';

export class TranslationSession {
  private port: Browser.runtime.Port | null = null;
  private blocks = new Map<string, ScannedBlock>();
  private state = new Map<string, BlockState>();
  private sentAt = new Map<string, number>();
  private toSend: string[] = [];
  private flushTimer: number | null = null;
  private keepaliveTimer: number | null = null;
  private intersection: IntersectionObserver | null = null;
  private mutation: MutationObserver | null = null;
  private pill: ProgressPill | null = null;
  private selectionUi: SelectionUI | null = null;
  private scope: TranslateScope = 'main';
  private rule: SiteRule | undefined;
  private hoverEnabled = false;
  private hoverKey: 'Shift' | 'Alt' | 'Control' | 'Meta' = 'Shift';
  private selectionEnabled = true;
  /** 페이지 전체를 바로 번역(화면 근처를 기다리지 않음) */
  private eager = false;
  private lastHover = 0;
  private selectionCounter = 0;
  private pendingSelection = new Map<string, string>();
  private listenersBound = false;
  active = false;
  mode: DisplayMode = 'bilingual';
  targetLang = 'ko';
  stylePreset: StylePreset = 'default';
  customCss = '';
  cached = 0;

  constructor(private doc: Document = document) {}

  // ---------- 포트 ----------

  connect() {
    if (this.port) return;
    const port = browser.runtime.connect({ name: PORT_NAME });
    this.port = port;
    port.onMessage.addListener((raw: unknown) => this.onWorkerMessage(raw as PortMessageFromWorker));
    port.onDisconnect.addListener(() => {
      if (this.port !== port) return;
      this.port = null;
      // 워커가 종료되면 진행 중이던 요청의 응답은 오지 않는다. 잠시 뒤 다시 연결해 보낸 문단을 다시 보낸다.
      if (this.inFlightIds().length > 0 || this.pendingSelection.size > 0) {
        window.setTimeout(() => this.resendInFlight(), RECONNECT_DELAY_MS);
      }
    });
    this.post({ type: 'hello', pageUrl: location.href, pageTitle: this.doc.title });
  }

  private inFlightIds(): string[] {
    return [...this.state].filter(([, st]) => st === 'sent').map(([id]) => id);
  }

  /** 연결이 끊긴 사이 응답을 잃은 문단·선택 번역을 다시 보낸다. */
  private resendInFlight() {
    for (const id of this.inFlightIds()) {
      this.state.set(id, 'pending');
      this.enqueue(id);
    }
    const lost = [...this.pendingSelection];
    if (lost.length > 0) {
      this.post({
        type: 'translate.request',
        pageUrl: location.href,
        pageTitle: this.doc.title,
        targetLang: this.targetLang,
        blocks: lost.map(([id, t]) => ({ id, text: t.replace(/&/g, '&amp;').replace(/</g, '&lt;') })),
      });
    }
  }

  private post(m: PortMessageFromContent) {
    if (!this.port) this.connect();
    this.port?.postMessage(m);
  }

  private onWorkerMessage(msg: PortMessageFromWorker) {
    switch (msg.type) {
      case 'hello.ack':
        this.targetLang = msg.settings.targetLang;
        this.stylePreset = msg.settings.stylePreset;
        this.customCss = msg.settings.customCss;
        this.hoverEnabled = msg.settings.hoverEnabled;
        this.hoverKey = msg.settings.hoverKey;
        this.selectionEnabled = msg.settings.selectionEnabled;
        this.eager = msg.settings.eagerTranslate;
        this.rule = msg.rule;
        // 번역이 설정 응답보다 먼저 시작됐으면, 화면 밖이라 기다리던 문단을 지금 보낸다.
        if (this.eager && this.active) this.sendAllPending();
        if (!this.active) this.mode = msg.settings.displayMode;
        else ensureStyles(this.doc, this.stylePreset, this.customCss);
        this.bindPageListeners();
        // 「항상 번역」 사이트는 연결되자마자 본문을 번역한다.
        if (this.rule?.mode === 'always' && !this.active) void this.start('main');
        return;
      case 'translate.result':
        msg.results.forEach((r) => (r.id.startsWith(SELECTION_PREFIX) ? this.applySelectionResult(r.id, r.text) : this.applyResult(r)));
        msg.failed.forEach((f) => (f.id.startsWith(SELECTION_PREFIX) ? this.applySelectionResult(f.id, null, f.reason) : this.applyFailure(f.id, f.reason)));
        this.refresh();
        return;
      case 'translate.progress':
        this.cached = msg.progress.cached;
        return;
      case 'error':
        console.warn('[llmt]', msg.message);
        this.pill?.update({ ...this.counts(), cached: this.cached, mode: this.mode });
        return;
    }
  }

  // ---------- 명령 ----------

  /** 'never' 규칙이면 번역을 막는 이유를 돌려준다. */
  blockedReason(): string | undefined {
    if (this.rule?.mode === 'never') return `사이트 규칙(${this.rule.match})이 이 사이트의 번역을 막고 있습니다.`;
    return undefined;
  }

  async start(scope: TranslateScope) {
    if (this.blockedReason()) return;
    if (this.active) {
      if (scope === this.scope) return;
      this.scope = scope;
      this.scan(findRoot(scope, this.doc));
      return;
    }
    this.active = true;
    this.scope = scope;
    ensureStyles(this.doc, this.stylePreset, this.customCss);
    this.connect();
    this.ensurePill();
    this.intersection = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const id = e.target.getAttribute('data-llmt-id');
        if (id && this.state.get(id) === 'pending') this.enqueue(id);
      }
    }, { rootMargin: VIEWPORT_MARGIN });
    this.mutation = new MutationObserver((records) => this.onMutations(records));
    this.mutation.observe(this.doc.body, { childList: true, subtree: true });
    this.scan(findRoot(scope, this.doc));
    this.refresh();
  }

  restore() {
    this.post({ type: 'translate.cancel' });
    this.intersection?.disconnect();
    this.mutation?.disconnect();
    this.intersection = null;
    this.mutation = null;
    this.stopKeepalive();
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.toSend = [];
    this.blocks.clear();
    this.state.clear();
    this.sentAt.clear();
    restoreAll(this.doc);
    this.cached = 0;
    this.pill?.remove();
    this.pill = null;
    this.selectionUi?.hideCard();
    this.active = false;
  }

  setMode(mode: DisplayMode) {
    this.mode = mode;
    this.blocks.forEach((b) => applyMode(b, mode));
    this.refresh();
  }

  toggle(scope: TranslateScope) {
    if (this.active) this.restore();
    else void this.start(scope);
  }

  status(): PageStatus {
    return { active: this.active, blocked: this.blockedReason(), mode: this.mode, ...this.counts() };
  }

  // ---------- 호버 번역(설계서 §5.8) ----------

  private bindPageListeners() {
    if (this.listenersBound) return;
    this.listenersBound = true;
    this.doc.addEventListener('mousemove', (e) => this.onMouseMove(e), { passive: true });
    this.doc.addEventListener('mouseup', (e) => this.onMouseUp(e));
    this.doc.addEventListener('mousedown', (e) => {
      if (this.selectionUi && !this.host(e.target)) this.selectionUi.hideButton();
    });
  }

  private host(target: EventTarget | null): boolean {
    return target instanceof Element && !!target.closest('.llmt-ui');
  }

  private keyHeld(e: MouseEvent): boolean {
    switch (this.hoverKey) {
      case 'Shift': return e.shiftKey;
      case 'Alt': return e.altKey;
      case 'Control': return e.ctrlKey;
      case 'Meta': return e.metaKey;
    }
  }

  private onMouseMove(e: MouseEvent) {
    if (!this.hoverEnabled || !this.keyHeld(e) || this.blockedReason()) return;
    const now = Date.now();
    if (now - this.lastHover < HOVER_THROTTLE_MS) return;
    this.lastHover = now;
    const target = e.target;
    if (!(target instanceof Element) || this.host(target)) return;
    if (target.closest(`[${ATTR_ROLE}]`)) return;
    // 이미 번역된 블록 안이면 할 일이 없다
    if (target.closest('[data-llmt-id]')) return;
    this.translateElement(target);
  }

  /** 마우스 아래 요소를 뿌리로 스캔해 그 문단(들)만 즉시 번역한다. 전체 번역 세션 없이도 동작한다. */
  translateElement(target: Element) {
    const root = target.closest('p, li, h1, h2, h3, h4, h5, h6, td, th, blockquote, dd, dt, figcaption, div, section, article') ?? target;
    ensureStyles(this.doc, this.stylePreset, this.customCss);
    this.connect();
    const found = collectBlocks({ scope: 'full', targetLang: this.targetLang, root, exclude: this.rule?.exclude });
    // div 처럼 큰 뿌리를 잡았으면 마우스가 있는 블록 하나만 남긴다
    const under = found.filter((b) => b.element.contains(target) || b.element === target);
    const chosen = under.length > 0 ? under.slice(-1) : found.slice(0, 1);
    for (const b of found) {
      if (!chosen.includes(b)) b.element.removeAttribute('data-llmt-id');
    }
    for (const b of chosen) {
      this.blocks.set(b.id, b);
      this.state.set(b.id, 'pending');
      this.enqueue(b.id);
    }
    if (chosen.length > 0) this.ensurePill();
    this.refresh();
  }

  // ---------- 선택 번역(설계서 §5.8) ----------

  private onMouseUp(e: MouseEvent) {
    if (!this.selectionEnabled || this.host(e.target)) return;
    setTimeout(() => {
      const text = this.doc.getSelection()?.toString().trim() ?? '';
      if ((text.match(/\p{L}/gu) ?? []).length < 2) {
        this.selectionUi?.hideButton();
        return;
      }
      this.ensureSelectionUi().showButtonAt(e.clientX, e.clientY);
    }, 0);
  }

  /** 현재 선택 영역(또는 주어진 텍스트)을 번역해 카드로 보여 준다. DOM 은 바꾸지 않는다. */
  translateSelection(text?: string) {
    const t = (text ?? this.doc.getSelection()?.toString() ?? '').trim();
    if (!t) return;
    const ui = this.ensureSelectionUi();
    if (!text) {
      ui.placeAtSelection();
      ui.hideButton();
    }
    ui.showCard('번역 중…', '');
    this.connect();
    const id = `${SELECTION_PREFIX}${++this.selectionCounter}`;
    this.pendingSelection.set(id, t);
    this.post({
      type: 'translate.request',
      pageUrl: location.href,
      pageTitle: this.doc.title,
      targetLang: this.targetLang,
      blocks: [{ id, text: t.replace(/&/g, '&amp;').replace(/</g, '&lt;') }],
    });
  }

  private ensureSelectionUi(): SelectionUI {
    this.selectionUi ??= new SelectionUI(
      { onTranslate: (t) => this.translateSelection(t), onExplain: (t) => void this.explainSelection(t) },
      this.doc,
    );
    return this.selectionUi;
  }

  /** 선택 영역을 문맥(문단·다른 언어판·절 제목)과 함께 보내 뜻을 설명받는다. 선택이 풀리기 전에 문맥을 모은다. */
  async explainSelection(text?: string) {
    const t = (text ?? this.doc.getSelection()?.toString() ?? '').trim();
    if (!t) return;
    const context = selectionContext(this.doc);
    const ui = this.ensureSelectionUi();
    if (!text) {
      ui.placeAtSelection();
      ui.hideButton();
    }
    ui.showCard('설명 중…', '');
    try {
      const r = await send({ type: 'explain', selection: t, context });
      ui.showExplanation(r.cached ? '설명 · 캐시' : '설명', explanationSections(r));
    } catch (e) {
      ui.showCard(`설명 실패 · ${e instanceof Error ? e.message : String(e)}`, '');
    }
  }

  private applySelectionResult(id: string, text: string | null, reason = '') {
    if (!this.pendingSelection.has(id)) return;
    this.pendingSelection.delete(id);
    if (!this.selectionUi) return;
    if (text === null) this.selectionUi.showCard(`번역 실패 · ${reason}`, '');
    else this.selectionUi.showCard('번역', text.replace(/&lt;/g, '<').replace(/&amp;/g, '&'));
  }

  private ensurePill() {
    this.pill ??= new ProgressPill({
      onRestore: () => this.restore(),
      onToggleMode: () => this.setMode(this.mode === 'bilingual' ? 'translation-only' : 'bilingual'),
    }, this.doc);
  }

  // ---------- 내부 ----------

  private scan(root: Element) {
    const found = collectBlocks({
      scope: this.scope,
      targetLang: this.targetLang,
      root,
      include: this.rule?.include,
      exclude: this.rule?.exclude,
    });
    for (const b of found) {
      this.blocks.set(b.id, b);
      this.state.set(b.id, 'pending');
      if (this.eager) this.enqueue(b.id);
      else this.intersection?.observe(b.element);
    }
  }

  /** 아직 보내지 않은 문단을 문서 순서대로 모두 보낸다(「페이지 전체를 바로 번역」). */
  private sendAllPending() {
    for (const [id, st] of this.state) if (st === 'pending') this.enqueue(id);
    this.refresh();
  }

  private onMutations(records: MutationRecord[]) {
    if (!this.active) return;
    const roots = new Set<Element>();
    for (const r of records) {
      r.addedNodes.forEach((n) => {
        if (n.nodeType !== Node.ELEMENT_NODE) return;
        const el = n as Element;
        if (el.closest(`[${ATTR_ROLE}], .llmt-ui`)) return; // 우리가 넣은 노드는 무시
        roots.add(el);
      });
    }
    if (roots.size === 0) return;
    const main = findRoot(this.scope, this.doc);
    roots.forEach((el) => {
      if (!main.contains(el)) return;
      this.scan(el);
    });
    this.refresh();
  }

  private enqueue(id: string) {
    this.state.set(id, 'sent');
    this.sentAt.set(id, Date.now());
    this.toSend.push(id);
    if (this.flushTimer) return;
    this.flushTimer = window.setTimeout(() => this.flush(), FLUSH_MS);
  }

  private flush() {
    this.flushTimer = null;
    if (this.toSend.length === 0) return;
    // 문서 순서대로 보내야 인접 문단이 같은 배치에 묶인다.
    const ids = this.toSend.sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
    this.toSend = [];
    const blocks: TranslateBlock[] = ids
      .map((id) => this.blocks.get(id))
      .filter((b): b is ScannedBlock => !!b)
      .map((b) => ({ id: b.id, text: b.text }));
    this.post({
      type: 'translate.request',
      pageUrl: location.href,
      pageTitle: this.doc.title,
      targetLang: this.targetLang,
      blocks,
    });
    this.startKeepalive();
  }

  private applyResult(r: TranslateBlock) {
    const block = this.blocks.get(r.id);
    if (!block) return;
    const restored = restore(r.text, block.slots, this.doc);
    if (!restored.ok) {
      this.applyFailure(r.id, `태그 복원 실패: ${restored.error}`);
      return;
    }
    renderTranslation(block, restored.fragment, this.mode);
    this.state.set(r.id, 'done');
    this.sentAt.delete(r.id);
  }

  private applyFailure(id: string, reason: string) {
    const block = this.blocks.get(id);
    if (!block) return;
    this.state.set(id, 'failed');
    this.sentAt.delete(id);
    renderFailure(block, reason, () => {
      this.state.set(id, 'pending');
      this.enqueue(id);
      this.refresh();
    });
  }

  private counts() {
    let done = 0, failed = 0, inFlight = 0;
    this.state.forEach((s) => {
      if (s === 'done') done += 1;
      else if (s === 'failed') failed += 1;
      else if (s === 'sent') inFlight += 1;
    });
    return { total: this.state.size, done, failed, inFlight };
  }

  private refresh() {
    this.pill?.update({ ...this.counts(), cached: this.cached, mode: this.mode });
    if (this.counts().inFlight === 0) this.stopKeepalive();
  }

  private startKeepalive() {
    if (this.keepaliveTimer) return;
    this.keepaliveTimer = window.setInterval(() => {
      if (this.counts().inFlight === 0) {
        this.stopKeepalive();
        return;
      }
      this.post({ type: 'keepalive' });
      // 연결은 살아 있는데 아주 오래 응답이 없는 블록만 다시 보낸다(마지막 안전장치).
      const now = Date.now();
      this.sentAt.forEach((t, id) => {
        if (now - t > STALE_RESEND_MS && this.state.get(id) === 'sent') {
          this.state.set(id, 'pending');
          this.enqueue(id);
        }
      });
    }, KEEPALIVE_MS);
  }

  private stopKeepalive() {
    if (this.keepaliveTimer) clearInterval(this.keepaliveTimer);
    this.keepaliveTimer = null;
  }
}
