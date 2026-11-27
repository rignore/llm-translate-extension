import type { ProviderConfig, Settings } from '@/shared/settings';
import type { ProviderTestResult } from '@/shared/messages';

export interface BatchRequest {
  systemPrompt: string;
  items: { id: string; text: string }[];
}

export interface BatchResult {
  items: { id: string; text: string }[];
  usage?: { inputTokens: number; outputTokens: number };
}

/** 번역 배치가 아닌 1회성 글 생성(선택 영역 설명 등). 구조화 출력 없이 평문을 받는다. */
export interface CompleteRequest {
  system: string;
  user: string;
  maxTokens: number;
}

export interface CompleteResult {
  text: string;
  usage?: { inputTokens: number; outputTokens: number };
}

export interface Provider {
  readonly config: ProviderConfig;
  /** 짧은 문장 1개를 번역해 키·모델·네트워크가 모두 정상인지 확인한다. */
  testConnection(): Promise<ProviderTestResult>;
  /** 옵션 페이지 모델 드롭다운용. 지원하지 않는 제공자는 빈 배열. */
  listModels(): Promise<string[]>;
  translateBatch(req: BatchRequest, signal: AbortSignal): Promise<BatchResult>;
  complete(req: CompleteRequest, signal?: AbortSignal): Promise<CompleteResult>;
}

export type ProviderErrorKind =
  | 'auth'
  | 'rate-limit'
  | 'not-found'
  | 'network'
  | 'refusal'
  | 'server'
  | 'truncated'
  | 'bad-response'
  | 'aborted'
  | 'unknown';

/** 제공자 호출 실패를 사용자 문장으로 바꿀 때 쓰는 공통 오류. */
export class ProviderError extends Error {
  constructor(
    message: string,
    public readonly kind: ProviderErrorKind,
    public readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'ProviderError';
  }

  /** 잠시 뒤 같은 요청을 다시 보내면 성공할 수 있는 오류인가. */
  get retryable(): boolean {
    return this.kind === 'rate-limit' || this.kind === 'server' || this.kind === 'network';
  }
}

export type SettingsLike = Pick<Settings, 'promptTemplate' | 'glossary' | 'sendPageTitle' | 'sourceLang'>;
