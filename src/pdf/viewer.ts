// PDF 번역 뷰어. 왼쪽에 원문 페이지를 그리고, 오른쪽에 그 페이지의 문단 번역을 나란히 보여 준다.
// 번역 요청은 웹 페이지 번역과 같은 포트·큐(서비스 워커의 Scheduler)를 쓴다. 그래서 캐시·재시도·
// 동시 요청 제한·사용량 기록이 그대로 적용된다.
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { PORT_NAME, send, type PortMessageFromContent, type PortMessageFromWorker } from '@/shared/messages';
import type { ExplainContext } from '@/shared/explain';
import { SelectionUI, explanationSections } from '@/content/ui';
import { escapeText, unescapeText } from '@/shared/tags';
import { originPatternOf } from '@/shared/pdf';
import { buildParagraphs, toRun, type PdfParagraph, type TextRun } from './layout';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

type ParaState = 'pending' | 'sent' | 'done' | 'failed';

interface PageView {
  index: number;
  row: HTMLElement;
  canvasWrap: HTMLElement;
  list: HTMLElement;
  width: number;
  height: number;
  started: boolean;
}

interface ParaView {
  para: PdfParagraph;
  page: PageView;
  el: HTMLElement;
  textEl: HTMLElement;
  state: ParaState;
  sentAt: number;
}

const KEEPALIVE_MS = 20_000;
// 연결이 끊겼을 때(워커 종료) 바로 다시 보낸다. 느린 응답은 기다린다(웹 페이지와 같은 규칙).
const STALE_RESEND_MS = 15 * 60_000;
const RECONNECT_DELAY_MS = 500;
const FLUSH_MS = 120;
const PAGE_MARGIN = '800px 0px'; // 화면 아래로 약 한 쪽 앞까지 미리 번역한다
const PREFS_KEY = 'llmt-pdf-prefs';

export class PdfViewer {
  private pdf: pdfjs.PDFDocumentProxy | null = null;
  private pages: PageView[] = [];
  private paras = new Map<string, ParaView>();
  private toSend: string[] = [];
  private flushTimer: number | null = null;
  private keepaliveTimer: number | null = null;
  private port: Browser.runtime.Port | null = null;
  private observer: IntersectionObserver | null = null;
  private targetLang = 'ko';
  private title = 'PDF';
  private cached = 0;
  private lastError = '';
  private prefs = { showOriginalText: false, hidePdf: false };
  private selectionUi: SelectionUI | null = null;
  private eager = false;
  private startingAll = false;

  constructor(
    private root: HTMLElement,
    private ui: { status: HTMLElement; title: HTMLElement; notice: HTMLElement; showOriginal: HTMLInputElement; hidePdf: HTMLInputElement; retry: HTMLButtonElement },
    private fileUrl: string | null,
  ) {
    try {
      Object.assign(this.prefs, JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}'));
    } catch {
      // 저장소를 못 쓰면 기본값
    }
    ui.showOriginal.checked = this.prefs.showOriginalText;
    ui.hidePdf.checked = this.prefs.hidePdf;
    this.applyPrefs();
    ui.showOriginal.addEventListener('change', () => this.setPref('showOriginalText', ui.showOriginal.checked));
    ui.hidePdf.addEventListener('change', () => this.setPref('hidePdf', ui.hidePdf.checked));
    ui.retry.addEventListener('click', () => this.retryFailed());
    root.addEventListener('mouseup', (e) => this.onMouseUp(e));
    document.addEventListener('mousedown', (e) => {
      if (!(e.target instanceof Element) || !e.target.closest('.llmt-ui')) this.selectionUi?.hideButton();
    });
  }

  // ---------- 선택 영역 설명 ----------

  private onMouseUp(e: MouseEvent) {
    setTimeout(() => {
      const text = document.getSelection()?.toString().trim() ?? '';
      if ((text.match(/\p{L}/gu) ?? []).length < 2 || !this.selectionContext()) {
        this.selectionUi?.hideButton();
        return;
      }
      this.selectionUi ??= new SelectionUI({ onExplain: (t) => void this.explainSelection(t) });
      this.selectionUi.showButtonAt(e.clientX, e.clientY);
    }, 0);
  }

  /** 선택이 든 문단(번역문 또는 원문 글자), 같은 문단의 다른 언어판, 앞쪽 절 제목. 번역 칸 밖이면 null. */
  private selectionContext(): ExplainContext | null {
    const sel = document.getSelection();
    if (!sel || sel.rangeCount === 0) return null;
    const node = sel.getRangeAt(0).commonAncestorContainer;
    const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    const paraEl = el?.closest<HTMLElement>('.para');
    const view = paraEl ? this.paras.get(paraEl.dataset.id ?? '') : undefined;
    if (!view) return null;
    const inOriginal = !!el?.closest('.orig');
    const translated = view.state === 'done' ? (view.textEl.textContent ?? '') : '';
    const ctx: ExplainContext = {
      pageTitle: this.title,
      paragraph: inOriginal || !translated ? view.para.text : translated,
      counterpart: inOriginal ? translated || undefined : view.para.text,
    };
    // 같은 문서에서 이 문단 앞(쪽·문단 순서)에 있는 가장 가까운 제목(원문). 페이지는 읽은 순서대로 처리되므로 id 로 비교한다.
    const pos = (id: string) => id.slice(1).split('-').map(Number) as [number, number];
    const before = (a: string, b: string) => {
      const [pa, ia] = pos(a);
      const [pb, ib] = pos(b);
      return pa < pb || (pa === pb && ia <= ib);
    };
    let heading: PdfParagraph | undefined;
    for (const p of this.paras.values()) {
      if (p.para.kind !== 'heading' || !before(p.para.id, view.para.id)) continue;
      if (!heading || before(heading.id, p.para.id)) heading = p.para;
    }
    ctx.section = heading?.text;
    return ctx;
  }

  private async explainSelection(text: string) {
    const context = this.selectionContext();
    if (!context || !this.selectionUi) return;
    this.selectionUi.showCard('설명 중…', '');
    try {
      const r = await send({ type: 'explain', selection: text, context });
      this.selectionUi.showExplanation(r.cached ? '설명 · 캐시' : '설명', explanationSections(r));
    } catch (e) {
      this.selectionUi.showCard(`설명 실패 · ${e instanceof Error ? e.message : String(e)}`, '');
    }
  }

  // ---------- 열기 ----------

  /** 주소의 PDF 를 내려받아 연다. 권한·파일 접근 문제면 안내를 띄우고 false. */
  async openUrl(url: string): Promise<boolean> {
    this.notice('PDF 를 불러오는 중입니다…');
    let data: ArrayBuffer;
    try {
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      data = await res.arrayBuffer();
    } catch (e) {
      await this.explainFetchFailure(url, e);
      return false;
    }
    await this.openData(data, fileNameOf(url));
    return true;
  }

  async openData(data: ArrayBuffer, name: string) {
    this.reset();
    this.notice('');
    try {
      const task = pdfjs.getDocument({
        data,
        cMapUrl: browser.runtime.getURL('/pdfjs/cmaps/' as '/'),
        cMapPacked: true,
        standardFontDataUrl: browser.runtime.getURL('/pdfjs/standard_fonts/' as '/'),
        isEvalSupported: false,
      });
      this.pdf = await task.promise;
    } catch (e) {
      this.notice(`PDF 를 열 수 없습니다: ${e instanceof Error ? e.message : String(e)}`, true);
      return;
    }
    const meta = await this.pdf.getMetadata().catch(() => null);
    const metaTitle = (meta?.info as { Title?: string } | undefined)?.Title?.trim();
    this.title = metaTitle || name;
    this.ui.title.textContent = this.title;
    document.title = `${this.title} — LLM Translate`;

    this.connect();
    this.observer = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const page = this.pages[Number((e.target as HTMLElement).dataset.page)];
        if (page && !page.started) void this.startPage(page);
      }
    }, { rootMargin: PAGE_MARGIN });

    for (let i = 0; i < this.pdf.numPages; i++) {
      const page = await this.pdf.getPage(i + 1);
      const vp = page.getViewport({ scale: 1 });
      this.pages.push(this.createPageRow(i, vp.width, vp.height));
    }
    this.pages.forEach((p) => this.observer!.observe(p.row));
    this.refresh();
    void this.startAllIfEager();
  }

  /** 「페이지 전체를 바로 번역」이면 화면에 오기 전의 쪽도 앞에서부터 차례로 읽어 번역을 보낸다. */
  private async startAllIfEager() {
    if (!this.eager || this.startingAll || this.pages.length === 0) return;
    this.startingAll = true;
    try {
      const doc = this.pdf;
      for (const p of this.pages) {
        // 도중에 다른 PDF 를 열었으면 멈춘다.
        if (this.pdf !== doc) break;
        if (!p.started) await this.startPage(p);
      }
    } finally {
      this.startingAll = false;
    }
  }

  private reset() {
    this.observer?.disconnect();
    this.observer = null;
    if (this.toSend.length || [...this.paras.values()].some((p) => p.state === 'sent')) this.post({ type: 'translate.cancel' });
    this.root.replaceChildren();
    this.pages = [];
    this.paras.clear();
    this.toSend = [];
    void this.pdf?.destroy();
    this.pdf = null;
  }

  private async explainFetchFailure(url: string, e: unknown) {
    const pattern = originPatternOf(url);
    if (url.startsWith('file:')) {
      this.notice(
        '내 컴퓨터의 PDF 를 읽으려면 크롬 확장 프로그램 관리 화면에서 LLM Translate 의 「세부정보」를 열고 「파일 URL에 대한 액세스 허용」을 켜야 합니다. 또는 위의 「PDF 파일 열기」로 파일을 직접 고르세요.',
        true,
      );
      return;
    }
    if (pattern && !(await browser.permissions.contains({ origins: [pattern] }))) {
      const host = new URL(url).hostname;
      const box = this.notice(`${host} 에서 PDF 를 내려받으려면 이 사이트 접근 권한이 필요합니다. 권한은 PDF 를 내려받는 데만 씁니다.`, true);
      const btn = document.createElement('button');
      btn.className = 'primary';
      btn.textContent = `${host} 접근 허용`;
      btn.addEventListener('click', async () => {
        const ok = await browser.permissions.request({ origins: [pattern] });
        if (ok) await this.openUrl(url);
      });
      box.append(' ', btn);
      return;
    }
    this.notice(`PDF 를 내려받지 못했습니다(${e instanceof Error ? e.message : String(e)}). 로그인이 필요한 PDF 라면 파일을 내려받은 뒤 「PDF 파일 열기」로 여세요.`, true);
  }

  // ---------- 페이지 ----------

  private createPageRow(index: number, width: number, height: number): PageView {
    const row = document.createElement('section');
    row.className = 'page';
    row.dataset.page = String(index);
    const canvasWrap = document.createElement('div');
    canvasWrap.className = 'pdf-page';
    canvasWrap.style.aspectRatio = `${width} / ${height}`;
    const label = document.createElement('div');
    label.className = 'page-no';
    label.textContent = `${index + 1}쪽`;
    const list = document.createElement('div');
    list.className = 'translations';
    list.append(label);
    row.append(canvasWrap, list);
    this.root.append(row);
    return { index, row, canvasWrap, list, width, height, started: false };
  }

  private async startPage(view: PageView) {
    view.started = true;
    if (!this.pdf) return;
    const page = await this.pdf.getPage(view.index + 1);
    await this.renderCanvas(page, view);

    const vp1 = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const runs: TextRun[] = [];
    for (const item of content.items) {
      if (!('str' in item)) continue;
      const run = toRun(item, pdfjs.Util.transform(vp1.transform, item.transform));
      if (run) runs.push(run);
    }
    const paras = buildParagraphs(runs, vp1.width, view.index);
    if (paras.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'empty';
      empty.textContent = runs.length === 0 ? '이 쪽에는 글자 정보가 없습니다(스캔한 이미지일 수 있습니다).' : '번역할 문단이 없습니다.';
      view.list.append(empty);
    }
    for (const para of paras) this.addParagraph(view, para);
    this.refresh();
  }

  private async renderCanvas(page: pdfjs.PDFPageProxy, view: PageView) {
    const cssWidth = view.canvasWrap.clientWidth || 600;
    const scale = cssWidth / view.width;
    const dpr = window.devicePixelRatio || 1;
    const vp = page.getViewport({ scale: scale * dpr });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(vp.width);
    canvas.height = Math.floor(vp.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    view.canvasWrap.append(canvas);
    try {
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
    } catch {
      // 렌더링이 실패해도 번역은 계속한다.
    }
  }

  private addParagraph(page: PageView, para: PdfParagraph) {
    const el = document.createElement('div');
    el.className = `para ${para.kind}`;
    el.dataset.id = para.id;
    const orig = document.createElement('div');
    orig.className = 'orig';
    orig.textContent = para.text;
    const textEl = document.createElement('div');
    textEl.className = 'text pending';
    textEl.textContent = '번역 대기 중…';
    el.append(orig, textEl);
    page.list.append(el);

    // 번역 문단에 마우스를 올리면 원문 페이지의 해당 위치를 표시한다.
    const mark = document.createElement('div');
    mark.className = 'mark';
    mark.style.left = `${(para.box.x / page.width) * 100}%`;
    mark.style.top = `${(para.box.y / page.height) * 100}%`;
    mark.style.width = `${(para.box.w / page.width) * 100}%`;
    mark.style.height = `${(para.box.h / page.height) * 100}%`;
    page.canvasWrap.append(mark);
    el.addEventListener('mouseenter', () => mark.classList.add('on'));
    el.addEventListener('mouseleave', () => mark.classList.remove('on'));

    const view: ParaView = { para, page, el, textEl, state: 'pending', sentAt: 0 };
    this.paras.set(para.id, view);
    this.enqueue(para.id);
  }

  // ---------- 번역 요청 ----------

  private connect() {
    if (this.port) return;
    const port = browser.runtime.connect({ name: PORT_NAME });
    this.port = port;
    port.onMessage.addListener((raw: unknown) => this.onWorkerMessage(raw as PortMessageFromWorker));
    port.onDisconnect.addListener(() => {
      if (this.port !== port) return;
      this.port = null;
      // 워커가 종료되면 진행 중이던 요청의 응답은 오지 않는다. 잠시 뒤 다시 연결해 보낸 문단을 다시 보낸다.
      if ([...this.paras.values()].some((p) => p.state === 'sent')) {
        window.setTimeout(() => {
          for (const p of this.paras.values()) if (p.state === 'sent') this.enqueue(p.para.id);
        }, RECONNECT_DELAY_MS);
      }
    });
    this.post({ type: 'hello', pageUrl: this.fileUrl ?? location.href, pageTitle: this.title });
  }

  private post(m: PortMessageFromContent) {
    if (!this.port) this.connect();
    this.port?.postMessage(m);
  }

  private enqueue(id: string) {
    this.toSend.push(id);
    if (this.flushTimer) return;
    this.flushTimer = window.setTimeout(() => this.flush(), FLUSH_MS);
  }

  private flush() {
    this.flushTimer = null;
    const ids = this.toSend.splice(0);
    const blocks = ids
      .map((id) => this.paras.get(id))
      .filter((p): p is ParaView => !!p && p.state !== 'done')
      .map((p) => {
        p.state = 'sent';
        p.sentAt = Date.now();
        p.textEl.textContent = '번역 중…';
        return { id: p.para.id, text: escapeText(p.para.text) };
      });
    if (blocks.length === 0) return;
    this.post({ type: 'translate.request', pageUrl: this.fileUrl ?? location.href, pageTitle: this.title, targetLang: this.targetLang, blocks });
    this.startKeepalive();
    this.refresh();
  }

  private onWorkerMessage(msg: PortMessageFromWorker) {
    switch (msg.type) {
      case 'hello.ack':
        this.targetLang = msg.settings.targetLang;
        document.documentElement.lang = this.targetLang;
        this.eager = msg.settings.eagerTranslate;
        void this.startAllIfEager();
        return;
      case 'translate.result':
        for (const r of msg.results) this.applyResult(r.id, r.text);
        for (const f of msg.failed) this.applyFailure(f.id, f.reason);
        this.refresh();
        return;
      case 'translate.progress':
        this.cached = msg.progress.cached;
        return;
      case 'error':
        this.lastError = msg.message;
        this.refresh();
        return;
    }
  }

  private applyResult(id: string, text: string) {
    const p = this.paras.get(id);
    if (!p) return;
    p.state = 'done';
    p.textEl.className = 'text';
    // 원문에 번호 태그가 없으니 모델이 태그를 만들어 내도 글자만 남긴다.
    p.textEl.textContent = unescapeText(text.replace(/<\/?\d+\/?>/g, ''));
  }

  private applyFailure(id: string, reason: string) {
    const p = this.paras.get(id);
    if (!p) return;
    p.state = 'failed';
    p.textEl.className = 'text failed';
    p.textEl.textContent = `번역하지 못했습니다: ${reason}`;
  }

  private retryFailed() {
    this.lastError = '';
    this.notice('');
    // 키 오류로 멈춘 큐는 서비스 워커에 남아 있어(설정도 그때 값) 새로 시작하게 한다. 진행 중이던 문단도 다시 보낸다.
    this.post({ type: 'translate.cancel' });
    for (const p of this.paras.values()) {
      if (p.state !== 'failed' && p.state !== 'sent') continue;
      p.state = 'pending';
      p.textEl.className = 'text pending';
      this.enqueue(p.para.id);
    }
    this.refresh();
  }

  private startKeepalive() {
    if (this.keepaliveTimer) return;
    this.keepaliveTimer = window.setInterval(() => {
      const waiting = [...this.paras.values()].filter((p) => p.state === 'sent');
      if (waiting.length === 0) {
        clearInterval(this.keepaliveTimer!);
        this.keepaliveTimer = null;
        return;
      }
      this.post({ type: 'keepalive' });
      // 연결은 살아 있는데 아주 오래 응답이 없는 문단만 다시 보낸다(마지막 안전장치).
      const now = Date.now();
      for (const p of waiting) if (now - p.sentAt > STALE_RESEND_MS) this.enqueue(p.para.id);
    }, KEEPALIVE_MS);
  }

  // ---------- 표시 ----------

  private counts() {
    let done = 0;
    let failed = 0;
    for (const p of this.paras.values()) {
      if (p.state === 'done') done++;
      else if (p.state === 'failed') failed++;
    }
    return { total: this.paras.size, done, failed, pagesStarted: this.pages.filter((p) => p.started).length };
  }

  private refresh() {
    const c = this.counts();
    const pending = c.total - c.done - c.failed;
    const parts = [pending > 0 ? `번역 중 ${c.done}/${c.total}문단` : `번역 완료 ${c.done}문단`];
    if (c.failed > 0) parts.push(`실패 ${c.failed}`);
    if (this.cached > 0) parts.push(`캐시 ${this.cached}`);
    parts.push(`${c.pagesStarted}/${this.pages.length}쪽 읽음`);
    this.ui.status.textContent = parts.join(' · ');
    this.ui.retry.hidden = c.failed === 0;
    if (this.lastError) this.notice(this.lastError, true);
  }

  private setPref(key: 'showOriginalText' | 'hidePdf', value: boolean) {
    this.prefs[key] = value;
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(this.prefs));
    } catch {
      // 저장 실패는 무시
    }
    this.applyPrefs();
  }

  private applyPrefs() {
    document.body.classList.toggle('show-original', this.prefs.showOriginalText);
    document.body.classList.toggle('hide-pdf', this.prefs.hidePdf);
  }

  /** 안내 줄을 바꾼다. 빈 문자열이면 숨긴다. */
  private notice(text: string, isError = false): HTMLElement {
    const box = this.ui.notice;
    box.textContent = text;
    box.hidden = !text;
    box.classList.toggle('error', isError);
    return box;
  }
}

function fileNameOf(url: string): string {
  try {
    const u = new URL(url);
    const last = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() ?? '');
    return last || u.hostname;
  } catch {
    return 'PDF';
  }
}
