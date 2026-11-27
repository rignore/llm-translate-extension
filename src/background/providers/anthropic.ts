import Anthropic from '@anthropic-ai/sdk';
import type { ProviderConfig } from '@/shared/settings';
import type { ProviderTestResult } from '@/shared/messages';
import { RESULT_SCHEMA, buildUserMessage } from '@/background/prompt';
import { ProviderError, type BatchRequest, type BatchResult, type CompleteRequest, type CompleteResult, type Provider } from './types';

/** 배치 1개(원문 1,500자 이하)의 번역 출력 상한. 넘치면 'truncated' 로 보고하고 Scheduler 가 배치를 쪼갠다. */
const MAX_OUTPUT_TOKENS = 8192;

export class AnthropicProvider implements Provider {
  private keyIndex = 0;

  constructor(
    readonly config: ProviderConfig,
    private readonly apiKeys: string[],
  ) {}

  /** 키가 여러 개면 요청마다 번갈아 쓴다(개인 키의 분당 한도 분산). */
  private client(): Anthropic {
    if (this.apiKeys.length === 0) {
      throw new ProviderError('API 키가 저장되어 있지 않습니다. 옵션 페이지에서 키를 입력하세요.', 'auth');
    }
    const apiKey = this.apiKeys[this.keyIndex % this.apiKeys.length];
    this.keyIndex += 1;
    // 서비스 워커에서 사용자 본인의 키로 호출하므로 브라우저 사용을 허용한다.
    // 키는 콘텐츠 스크립트·팝업으로 절대 넘기지 않는다(설계서 §7.1).
    // 재시도는 Scheduler 가 초당 요청 한도와 함께 관리하므로 SDK 자체 재시도는 끈다.
    return new Anthropic({
      apiKey,
      dangerouslyAllowBrowser: true,
      maxRetries: 0,
      baseURL: this.config.baseUrl?.trim() || undefined,
    });
  }

  async testConnection(): Promise<ProviderTestResult> {
    const started = performance.now();
    try {
      const res = await this.client().messages.create({
        model: this.config.model,
        max_tokens: 256,
        output_config: { effort: 'low' },
        system: 'You are a translator. Output only the translation, nothing else.',
        messages: [{ role: 'user', content: 'Translate into Korean: "Hello, world."' }],
      });
      if (res.stop_reason === 'refusal') {
        throw new ProviderError('모델이 요청을 거절했습니다(refusal).', 'refusal');
      }
      const text = res.content
        .filter((b): b is Anthropic.TextBlock => b.type === 'text')
        .map((b) => b.text)
        .join('')
        .trim();
      return {
        ok: true,
        model: res.model,
        message: text || '(빈 응답)',
        latencyMs: Math.round(performance.now() - started),
      };
    } catch (e) {
      const err = toProviderError(e);
      return {
        ok: false,
        model: this.config.model,
        message: err.message,
        latencyMs: Math.round(performance.now() - started),
      };
    }
  }

  async listModels(): Promise<string[]> {
    try {
      const ids: string[] = [];
      for await (const m of this.client().models.list({ limit: 100 })) {
        ids.push(m.id);
      }
      return ids;
    } catch (e) {
      throw toProviderError(e);
    }
  }

  async translateBatch(req: BatchRequest, signal: AbortSignal): Promise<BatchResult> {
    let res: Anthropic.Beta.BetaMessage;
    try {
      // 구조화 출력으로 {items:[{id,text}]} 형태를 강제해 파싱 실패를 없앤다(설계서 §5.4).
      // 시스템 프롬프트는 배치마다 같으므로 프롬프트 캐시를 건다.
      // 안전 분류기가 번역 요청을 거절하면 서버가 대체 모델로 같은 요청을 이어 간다(fallbacks).
      res = await this.client().beta.messages.create(
        {
          model: this.config.model,
          max_tokens: MAX_OUTPUT_TOKENS,
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          output_config: { effort: 'low', format: { type: 'json_schema', schema: RESULT_SCHEMA } },
          system: [{ type: 'text', text: req.systemPrompt, cache_control: { type: 'ephemeral' } }],
          messages: [{ role: 'user', content: buildUserMessage(req.items) }],
        },
        { signal },
      );
    } catch (e) {
      throw toProviderError(e);
    }
    if (res.stop_reason === 'refusal') {
      throw new ProviderError('모델이 이 문단의 번역을 거절했습니다.', 'refusal');
    }
    if (res.stop_reason === 'max_tokens') {
      throw new ProviderError('응답이 출력 상한에서 잘렸습니다.', 'truncated');
    }
    const text = res.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('');
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new ProviderError('응답이 JSON 이 아닙니다.', 'bad-response');
    }
    const items = (parsed as { items?: unknown }).items;
    if (!Array.isArray(items)) throw new ProviderError('응답에 items 배열이 없습니다.', 'bad-response');
    return {
      items: items
        .filter((it): it is { id: string; text: string } => typeof it?.id === 'string' && typeof it?.text === 'string')
        .map((it) => ({ id: it.id, text: it.text })),
      usage: { inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens },
    };
  }

  /** 평문 1회 생성(선택 영역 설명 등). */
  async complete(req: CompleteRequest, signal?: AbortSignal): Promise<CompleteResult> {
    let res: Anthropic.Message;
    try {
      res = await this.client().messages.create(
        {
          model: this.config.model,
          max_tokens: req.maxTokens,
          output_config: { effort: 'low' },
          system: req.system,
          messages: [{ role: 'user', content: req.user }],
        },
        { signal },
      );
    } catch (e) {
      throw toProviderError(e);
    }
    if (res.stop_reason === 'refusal') throw new ProviderError('모델이 요청을 거절했습니다.', 'refusal');
    const text = res.content
      .filter((b): b is Anthropic.TextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('')
      .trim();
    if (!text) throw new ProviderError('빈 응답을 받았습니다.', 'bad-response');
    return { text, usage: { inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens } };
  }
}

/** SDK 예외를 사용자 문장으로. 가장 구체적인 타입부터 본다. */
export function toProviderError(e: unknown): ProviderError {
  if (e instanceof ProviderError) return e;
  if (e instanceof Anthropic.APIUserAbortError) {
    return new ProviderError('요청이 취소되었습니다.', 'aborted');
  }
  if (e instanceof Anthropic.AuthenticationError) {
    return new ProviderError('API 키가 올바르지 않습니다(401).', 'auth');
  }
  if (e instanceof Anthropic.PermissionDeniedError) {
    return new ProviderError('이 키로는 요청할 권한이 없습니다(403).', 'auth');
  }
  if (e instanceof Anthropic.NotFoundError) {
    return new ProviderError('모델 이름을 찾을 수 없습니다(404). 모델명을 확인하세요.', 'not-found');
  }
  if (e instanceof Anthropic.RateLimitError) {
    const header = e.headers?.get('retry-after');
    const retryAfterMs = header ? Number(header) * 1000 : undefined;
    return new ProviderError('요청 한도를 넘었습니다(429). 잠시 뒤 다시 시도하세요.', 'rate-limit', retryAfterMs);
  }
  if (e instanceof Anthropic.APIConnectionError) {
    return new ProviderError(
      '네트워크 연결에 실패했습니다. 인터넷 연결과 확장의 호스트 권한을 확인하세요.',
      'network',
    );
  }
  if (e instanceof Anthropic.APIError) {
    const status = e.status ?? 0;
    const kind = status >= 500 ? 'server' : 'unknown';
    return new ProviderError(`API 오류 ${status || '(상태 없음)'}: ${e.message}`, kind);
  }
  if (e instanceof DOMException && e.name === 'AbortError') {
    return new ProviderError('요청이 취소되었습니다.', 'aborted');
  }
  const msg = e instanceof Error ? e.message : String(e);
  return new ProviderError(msg, 'unknown');
}
