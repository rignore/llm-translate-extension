import {
  PORT_NAME,
  sendToTab,
  type Envelope,
  type PageCommand,
  type PortMessageFromContent,
  type PortMessageFromWorker,
  type Request,
} from '@/shared/messages';
import { findRule } from '@/shared/site-rules';
import { syncSiteScripts } from '@/background/site-scripts';
import {
  describeKeys,
  loadSecrets,
  loadSettings,
  saveSecrets,
  saveSettings,
} from '@/shared/settings';
import { getProvider } from '@/background/providers';
import { Scheduler } from '@/background/scheduler';
import { cacheStats, clearCache } from '@/background/cache';
import { clearUsage, loadUsage, monthKey } from '@/background/usage';
import { exportBundle, importBundle } from '@/background/transfer';
import { isViewerUrl, looksLikePdfUrl, viewerUrl } from '@/shared/pdf';
import { explain } from '@/background/explain';

// 서비스 워커는 30초 동안 이벤트가 없으면 종료된다(설계서 §3). 번역 중에는 콘텐츠 스크립트가
// 20초마다 keepalive 를 보내 살려 둔다. 아래 두 Map 은 워커가 살아 있는 동안만 유효한 캐시이며,
// 워커가 죽으면 콘텐츠 스크립트가 응답 없는 블록을 다시 보내 복구한다.
const ports = new Map<number, Browser.runtime.Port>();
const scheduler = new Scheduler((settings) => getProvider(settings.activeProviderId));

const MENU_PAGE = 'llmt-translate-page';
const MENU_SELECTION = 'llmt-translate-selection';
const MENU_EXPLAIN = 'llmt-explain-selection';

export default defineBackground(() => {
  // ---------- 설치 시: 우클릭 메뉴·자동 주입 스크립트 ----------
  browser.runtime.onInstalled.addListener(() => {
    browser.contextMenus.create({ id: MENU_PAGE, title: '이 페이지 번역 / 원문 보기', contexts: ['page'] });
    browser.contextMenus.create({ id: MENU_SELECTION, title: '선택 영역 번역', contexts: ['selection'] });
    browser.contextMenus.create({ id: MENU_EXPLAIN, title: '선택 영역 설명', contexts: ['selection'] });
    void syncSiteScripts();
  });
  browser.runtime.onStartup.addListener(() => void syncSiteScripts());
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings) void syncSiteScripts();
  });

  // ---------- 우클릭 메뉴 ----------
  browser.contextMenus.onClicked.addListener((info, tab) => {
    if (tab?.id === undefined) return;
    if (info.menuItemId === MENU_PAGE) void commandTab(tab.id, { type: 'page.toggle', scope: 'main' });
    else if (info.menuItemId === MENU_SELECTION) void commandTab(tab.id, { type: 'page.translateSelection' });
    else if (info.menuItemId === MENU_EXPLAIN) void commandTab(tab.id, { type: 'page.explainSelection' });
  });

  // ---------- 단축키(manifest commands) ----------
  browser.commands.onCommand.addListener(async (command) => {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined) return;
    if (command === 'translate-page') void commandTab(tab.id, { type: 'page.toggle', scope: 'main' });
    else if (command === 'translate-full') void commandTab(tab.id, { type: 'page.toggle', scope: 'full' });
  });

  // ---------- 1회성 요청 ----------
  browser.runtime.onMessage.addListener((msg: Request, _sender, sendResponse) => {
    handleRequest(msg)
      .then((data) => sendResponse({ ok: true, data } satisfies Envelope<unknown>))
      .catch((e: unknown) =>
        sendResponse({ ok: false, error: e instanceof Error ? e.message : String(e) } satisfies Envelope<never>),
      );
    return true; // 비동기 응답
  });

  // ---------- 콘텐츠 스크립트 포트 ----------
  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== PORT_NAME) return;
    const tabId = port.sender?.tab?.id;
    if (tabId === undefined) return;
    ports.set(tabId, port);

    port.onMessage.addListener((raw: unknown) => {
      void handlePortMessage(tabId, port, raw as PortMessageFromContent);
    });
    port.onDisconnect.addListener(() => {
      ports.delete(tabId);
      scheduler.cancel(tabId);
    });
  });
});

async function handleRequest(msg: Request): Promise<unknown> {
  switch (msg.type) {
    case 'settings.get':
      return loadSettings();

    case 'settings.set':
      await saveSettings(msg.settings);
      return { ok: true };

    case 'secrets.setKeys': {
      const secrets = await loadSecrets();
      secrets[msg.providerId] = { apiKeys: msg.apiKeys };
      await saveSecrets(secrets);
      return describeKeys(msg.apiKeys);
    }

    case 'secrets.status': {
      const secrets = await loadSecrets();
      return describeKeys(secrets[msg.providerId]?.apiKeys);
    }

    case 'provider.test': {
      const provider = await getProvider(msg.providerId);
      return provider.testConnection();
    }

    case 'provider.listModels': {
      const provider = await getProvider(msg.providerId);
      return { models: await provider.listModels() };
    }

    case 'page.inject':
      return injectContentScript(msg.tabId);

    case 'cache.stats':
      return cacheStats();

    case 'cache.clear':
      await clearCache();
      return { ok: true };

    case 'siteRules.sync':
      return syncSiteScripts();

    case 'usage.get':
      return { usage: await loadUsage(), month: monthKey() };

    case 'usage.clear':
      await clearUsage();
      return { ok: true };

    case 'settings.export':
      return exportBundle(msg.includeKeys);

    case 'settings.import': {
      const r = await importBundle(msg.payload);
      await syncSiteScripts();
      return r;
    }

    case 'pdf.detect':
      return detectPdf(msg.tabId);

    case 'pdf.open':
      return openPdfViewer(msg.tabId);

    case 'explain': {
      const settings = await loadSettings();
      const provider = await getProvider(settings.activeProviderId);
      return explain(provider, settings, msg.selection, msg.context);
    }

    default: {
      const never: never = msg;
      throw new Error(`알 수 없는 요청: ${JSON.stringify(never)}`);
    }
  }
}

/** 단축키·우클릭 메뉴처럼 activeTab 이 주어지는 사용자 동작에서: 주입 뒤 명령을 보낸다. PDF 탭이면 번역 뷰어로 연다. */
async function commandTab(tabId: number, cmd: PageCommand) {
  if (cmd.type !== 'page.translateSelection' && cmd.type !== 'page.explainSelection') {
    const d = await detectPdf(tabId);
    if (d.viewer) return; // 이미 PDF 번역 뷰어다.
    if (d.pdf) {
      await openPdfViewer(tabId);
      return;
    }
  }
  const r = await injectContentScript(tabId);
  if (!r.ok) return;
  try {
    await sendToTab(tabId, cmd);
  } catch {
    // 브라우저 내부 페이지 등 응답이 없으면 무시
  }
}

/** 팝업이 열린 탭(activeTab)에 콘텐츠 스크립트를 주입한다. 이미 연결돼 있으면 건너뛴다. */
async function injectContentScript(tabId: number): Promise<{ ok: boolean; message?: string }> {
  if (ports.has(tabId)) return { ok: true, message: 'already-connected' };
  try {
    await browser.scripting.executeScript({
      target: { tabId },
      files: ['/content-scripts/content.js'],
    });
    return { ok: true };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { ok: false, message };
  }
}

/** 크롬·파이어폭스의 내장 PDF 뷰어에는 콘텐츠 스크립트를 넣을 수 없어, PDF 탭을 먼저 가려낸다. */
async function detectPdf(tabId: number): Promise<{ pdf: boolean; viewer: boolean; url: string }> {
  const tab = await browser.tabs.get(tabId);
  const url = tab.url ?? '';
  if (isViewerUrl(url)) return { pdf: false, viewer: true, url };
  if (looksLikePdfUrl(url)) return { pdf: true, viewer: false, url };
  try {
    const [res] = await browser.scripting.executeScript({ target: { tabId }, func: () => document.contentType });
    return { pdf: res?.result === 'application/pdf', viewer: false, url };
  } catch {
    return { pdf: false, viewer: false, url };
  }
}

async function openPdfViewer(tabId: number): Promise<{ ok: boolean }> {
  const tab = await browser.tabs.get(tabId);
  if (!tab.url) return { ok: false };
  await browser.tabs.update(tabId, { url: viewerUrl(tab.url) });
  return { ok: true };
}

async function handlePortMessage(tabId: number, port: Browser.runtime.Port, msg: PortMessageFromContent) {
  const reply = (m: PortMessageFromWorker) => {
    try {
      port.postMessage(m);
    } catch {
      // 포트가 이미 닫혔으면 버린다.
    }
  };
  switch (msg.type) {
    case 'keepalive':
      // 메시지 수신 자체가 워커의 유휴 타이머를 초기화한다(크롬 114+). 할 일 없음.
      return;
    case 'hello': {
      const s = await loadSettings();
      reply({
        type: 'hello.ack',
        settings: {
          targetLang: s.targetLang,
          displayMode: s.displayMode,
          stylePreset: s.stylePreset,
          customCss: s.customCss,
          hoverEnabled: s.hoverEnabled,
          hoverKey: s.hoverKey,
          selectionEnabled: s.selectionEnabled,
          eagerTranslate: s.eagerTranslate,
        },
        rule: findRule(s.siteRules, msg.pageUrl),
      });
      return;
    }
    case 'translate.request': {
      const settings = await loadSettings();
      await scheduler.enqueue(tabId, reply, settings, {
        targetLang: msg.targetLang,
        pageTitle: msg.pageTitle,
        blocks: msg.blocks,
      });
      return;
    }
    case 'translate.cancel':
      scheduler.cancel(tabId);
      return;
  }
}
