// 확장 내부 메시지 규약.
// - runtime.sendMessage: 옵션·팝업이 서비스 워커에 보내는 1회성 요청/응답
// - tabs.sendMessage: 팝업이 현재 탭의 콘텐츠 스크립트에 보내는 명령(번역·원문 보기·모드)
// - runtime.connect 포트: 콘텐츠 스크립트와 서비스 워커의 장기 연결(번역 큐·keepalive)

import type { DisplayMode, KeyStatus, Settings, TranslateScope } from './settings';
import type { SiteRule } from './site-rules';
import type { CacheStats } from '@/background/cache';
import type { UsageByMonth } from '@/background/usage';
import type { ExplainContext, Explanation } from './explain';

// ---------- 1회성 요청(서비스 워커) ----------

export type Request =
  | { type: 'settings.get' }
  | { type: 'settings.set'; settings: Settings }
  | { type: 'secrets.setKeys'; providerId: string; apiKeys: string[] }
  | { type: 'secrets.status'; providerId: string }
  | { type: 'provider.test'; providerId: string }
  | { type: 'provider.listModels'; providerId: string }
  | { type: 'page.inject'; tabId: number }
  | { type: 'cache.stats' }
  | { type: 'cache.clear' }
  /** 'always' 규칙에 맞는 사이트의 자동 주입 스크립트를 다시 등록한다(권한 있는 패턴만). */
  | { type: 'siteRules.sync' }
  | { type: 'usage.get' }
  | { type: 'usage.clear' }
  /** 설정(선택적으로 키 포함)을 JSON 으로 내보낸다. 키는 서비스 워커만 읽을 수 있어 여기서 묶는다. */
  | { type: 'settings.export'; includeKeys: boolean }
  | { type: 'settings.import'; payload: unknown }
  /** 탭이 PDF 를 보여 주는지 판단한다(내용 형식을 읽고, 못 읽으면 주소로 추정). */
  | { type: 'pdf.detect'; tabId: number }
  /** 탭을 PDF 번역 뷰어로 다시 연다. */
  | { type: 'pdf.open'; tabId: number }
  /** 선택 영역을 문맥에 맞춰 설명한다(뜻·이 글에서·예시). */
  | { type: 'explain'; selection: string; context: ExplainContext };

export interface ProviderTestResult {
  ok: boolean;
  model: string;
  /** 성공 시 모델이 돌려준 짧은 번역 결과. 실패 시 사용자에게 보여 줄 원인. */
  message: string;
  latencyMs: number;
}

export type ResponseFor<R extends Request> = R extends { type: 'settings.get' }
  ? Settings
  : R extends { type: 'settings.set' }
    ? { ok: true }
    : R extends { type: 'secrets.setKeys' }
      ? KeyStatus
      : R extends { type: 'secrets.status' }
        ? KeyStatus
        : R extends { type: 'provider.test' }
          ? ProviderTestResult
          : R extends { type: 'provider.listModels' }
            ? { models: string[] }
            : R extends { type: 'page.inject' }
              ? { ok: boolean; message?: string }
              : R extends { type: 'cache.stats' }
                ? { persistent: CacheStats; session: CacheStats }
                : R extends { type: 'cache.clear' }
                  ? { ok: true }
                  : R extends { type: 'siteRules.sync' }
                    ? { registered: string[] }
                    : R extends { type: 'usage.get' }
                      ? { usage: UsageByMonth; month: string }
                      : R extends { type: 'usage.clear' }
                        ? { ok: true }
                        : R extends { type: 'settings.export' }
                          ? ExportBundle
                          : R extends { type: 'settings.import' }
                            ? ImportResult
                            : R extends { type: 'pdf.detect' }
                              ? { pdf: boolean; viewer: boolean; url: string }
                              : R extends { type: 'pdf.open' }
                                ? { ok: boolean }
                                : R extends { type: 'explain' }
                                  ? Explanation
                                  : never;

export interface ExportBundle {
  app: 'llm-translate-extension';
  version: 1;
  exportedAt: string;
  settings: Settings;
  /** includeKeys 일 때만 */
  secrets?: Record<string, { apiKeys: string[] }>;
}

export interface ImportResult {
  ok: true;
  providers: number;
  siteRules: number;
  keysImported: number;
  /** 'always' 규칙·커스텀 주소 중 접근 권한이 아직 없는 패턴. 옵션 페이지에서 사용자 클릭으로 요청해야 한다. */
  needPermissions: string[];
}

export type Envelope<T> = { ok: true; data: T } | { ok: false; error: string };

export async function send<R extends Request>(req: R): Promise<ResponseFor<R>> {
  const res = (await browser.runtime.sendMessage(req)) as Envelope<ResponseFor<R>> | undefined;
  if (!res) throw new Error('서비스 워커가 응답하지 않았습니다.');
  if (!res.ok) throw new Error(res.error);
  return res.data;
}

// ---------- 탭 명령(팝업 → 콘텐츠 스크립트) ----------

export interface PageStatus {
  active: boolean;
  /** 'never' 규칙 등으로 번역을 막은 이유. 비어 있으면 번역 가능. */
  blocked?: string;
  mode: DisplayMode;
  total: number;
  done: number;
  failed: number;
  inFlight: number;
}

export type PageCommand =
  | { type: 'page.status' }
  | { type: 'page.translate'; scope: TranslateScope }
  | { type: 'page.restore' }
  | { type: 'page.setMode'; mode: DisplayMode }
  /** 현재 선택 영역을 번역해 카드로 보여 준다(우클릭 메뉴용). */
  | { type: 'page.translateSelection' }
  /** 현재 선택 영역을 문맥에 맞춰 설명해 카드로 보여 준다(우클릭 메뉴용). */
  | { type: 'page.explainSelection' }
  /** 번역 중이면 원문 보기, 아니면 번역(단축키용). */
  | { type: 'page.toggle'; scope: TranslateScope };

export async function sendToTab(tabId: number, cmd: PageCommand): Promise<PageStatus> {
  const res = (await browser.tabs.sendMessage(tabId, cmd)) as PageStatus | undefined;
  if (!res) throw new Error('페이지가 응답하지 않았습니다.');
  return res;
}

// ---------- 포트 메시지(콘텐츠 스크립트와 서비스 워커 사이) ----------

export const PORT_NAME = 'llmt';

export interface TranslateBlock {
  id: string;
  /** 인라인 마크업을 번호 태그로 바꾼 문단 텍스트. */
  text: string;
}

export interface FailedBlock {
  id: string;
  reason: string;
}

export type PortMessageFromContent =
  | { type: 'keepalive' }
  | { type: 'hello'; pageUrl: string; pageTitle: string }
  | {
      type: 'translate.request';
      pageUrl: string;
      pageTitle: string;
      targetLang: string;
      blocks: TranslateBlock[];
    }
  | { type: 'translate.cancel' };

export interface Progress {
  queued: number;
  inFlight: number;
  done: number;
  failed: number;
  /** API 를 부르지 않고 캐시에서 채운 문단 수 */
  cached: number;
}

export type PortMessageFromWorker =
  | {
      type: 'hello.ack';
      settings: Pick<Settings, 'targetLang' | 'displayMode' | 'stylePreset' | 'customCss' | 'hoverEnabled' | 'hoverKey' | 'selectionEnabled' | 'eagerTranslate'>;
      /** 이 페이지 URL 에 맞는 사이트 규칙 */
      rule?: SiteRule;
    }
  | { type: 'translate.result'; results: TranslateBlock[]; failed: FailedBlock[] }
  | { type: 'translate.progress'; progress: Progress }
  | { type: 'error'; message: string };
