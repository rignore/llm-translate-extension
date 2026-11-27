// OpenAI 호환 Chat Completions 어댑터(설계서 §5.5).
// OpenAI·Gemini(OpenAI 호환 엔드포인트)·DeepSeek·OpenRouter·Groq·Ollama·LM Studio 를 같은 코드로 부른다.
// JSON 강제는 json_schema → json_object → none 순으로, 제공자가 400 으로 거부하면 한 단계씩 내린다.
import type { JsonMode, ProviderConfig } from '@/shared/settings';
import type { ProviderTestResult } from '@/shared/messages';
import { RESULT_SCHEMA, buildUserMessage } from '@/background/prompt';
import { ProviderError, type BatchRequest, type BatchResult, type CompleteRequest, type CompleteResult, type Provider } from './types';

const MAX_OUTPUT_TOKENS = 8192;
const JSON_MODE_ORDER: JsonMode[] = ['json_schema', 'json_object', 'none'];

interface ChatResponse {
  choices?: { message?: { content?: string | null }; finish_reason?: string | null }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string; type?: string };
}

export class OpenAICompatibleProvider implements Provider {
  private keyIndex = 0;
  private jsonMode: JsonMode;

  constructor(
    readonly config: ProviderConfig,
    private readonly apiKeys: string[],
    // fetch 를 메서드 속성으로 들고 부르면 this 가 묶여 "Illegal invocation" 이 난다. 화살표 함수로 감싼다.
    private readonly fetchImpl: typeof fetch = (input, init) => fetch(input, init),
  ) {
    this.jsonMode = config.jsonMode ?? 'json_schema';
  }

  private baseUrl(): string {
    const url = this.config.baseUrl?.trim().replace(/\/+$/, '');
    if (!url) throw new ProviderError('base URL 이 비어 있습니다. 옵션 페이지에서 주소를 입력하세요.', 'not-found');
    return url;
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'content-type': 'application/json' };
    if (this.apiKeys.length > 0) {
      const key = this.apiKeys[this.keyIndex % this.apiKeys.length]!;
      this.keyIndex += 1;
      h.authorization = `Bearer ${key}`;
    }
    return h;
  }

  private async chat(body: Record<string, unknown>, signal?: AbortSignal): Promise<ChatResponse> {
    const url = `${this.baseUrl()}/chat/completions`;
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(body),
        signal,
      });
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') throw new ProviderError('요청이 취소되었습니다.', 'aborted');
      throw new ProviderError(
        '네트워크 연결에 실패했습니다. 주소·인터넷 연결·확장의 호스트 권한을 확인하세요.',
        'network',
      );
    }
    const text = await res.text();
    let json: ChatResponse = {};
    try {
      json = text ? (JSON.parse(text) as ChatResponse) : {};
    } catch {
      if (res.ok) throw new ProviderError('응답이 JSON 이 아닙니다.', 'bad-response');
    }
    if (!res.ok) throw httpError(res, json.error?.message ?? text.slice(0, 200));
    return json;
  }

  async testConnection(): Promise<ProviderTestResult> {
    const started = performance.now();
    try {
      const res = await this.chat({
        model: this.config.model,
        max_tokens: 256,
        messages: [
          { role: 'system', content: 'You are a translator. Output only the translation, nothing else.' },
          { role: 'user', content: 'Translate into Korean: "Hello, world."' },
        ],
      });
      const content = res.choices?.[0]?.message?.content?.trim() ?? '';
      return { ok: true, model: this.config.model, message: content || '(빈 응답)', latencyMs: Math.round(performance.now() - started) };
    } catch (e) {
      const err = e instanceof ProviderError ? e : new ProviderError(String(e), 'unknown');
      return { ok: false, model: this.config.model, message: err.message, latencyMs: Math.round(performance.now() - started) };
    }
  }

  async listModels(): Promise<string[]> {
    const url = `${this.baseUrl()}/models`;
    let res: Response;
    try {
      res = await this.fetchImpl(url, { headers: this.headers() });
    } catch {
      throw new ProviderError('네트워크 연결에 실패했습니다. 주소·인터넷 연결·확장의 호스트 권한을 확인하세요.', 'network');
    }
    const text = await res.text();
    if (!res.ok) throw httpError(res, text.slice(0, 200));
    try {
      const json = JSON.parse(text) as { data?: { id?: string }[] };
      return (json.data ?? []).map((m) => m.id).filter((id): id is string => typeof id === 'string').sort();
    } catch {
      throw new ProviderError('모델 목록 응답을 읽을 수 없습니다.', 'bad-response');
    }
  }

  /** 평문 1회 생성(선택 영역 설명 등). JSON 강제 없이 보낸다. */
  async complete(req: CompleteRequest, signal?: AbortSignal): Promise<CompleteResult> {
    const res = await this.chat(
      {
        model: this.config.model,
        max_tokens: req.maxTokens,
        temperature: 0.3,
        messages: [
          { role: 'system', content: req.system },
          { role: 'user', content: req.user },
        ],
      },
      signal,
    );
    const text = res.choices?.[0]?.message?.content?.trim() ?? '';
    if (!text) throw new ProviderError('빈 응답을 받았습니다.', 'bad-response');
    const u = res.usage;
    return { text, usage: u ? { inputTokens: u.prompt_tokens ?? 0, outputTokens: u.completion_tokens ?? 0 } : undefined };
  }

  async translateBatch(req: BatchRequest, signal: AbortSignal): Promise<BatchResult> {
    for (;;) {
      const body: Record<string, unknown> = {
        model: this.config.model,
        max_tokens: MAX_OUTPUT_TOKENS,
        temperature: 0.2,
        messages: [
          { role: 'system', content: req.systemPrompt + jsonHint(this.jsonMode) },
          { role: 'user', content: buildUserMessage(req.items) },
        ],
      };
      if (this.jsonMode === 'json_schema') {
        body.response_format = { type: 'json_schema', json_schema: { name: 'translation', strict: true, schema: RESULT_SCHEMA } };
      } else if (this.jsonMode === 'json_object') {
        body.response_format = { type: 'json_object' };
      }
      let res: ChatResponse;
      try {
        res = await this.chat(body, signal);
      } catch (e) {
        // 제공자가 response_format 을 모르면 400 을 돌려준다. 한 단계 낮춰 다시 보낸다.
        if (e instanceof ProviderError && e.kind === 'unknown' && this.jsonMode !== 'none' && /response_format|json_schema|schema|format/i.test(e.message)) {
          this.jsonMode = JSON_MODE_ORDER[JSON_MODE_ORDER.indexOf(this.jsonMode) + 1] ?? 'none';
          continue;
        }
        throw e;
      }
      const choice = res.choices?.[0];
      if (!choice) throw new ProviderError('응답에 choices 가 없습니다.', 'bad-response');
      if (choice.finish_reason === 'length') throw new ProviderError('응답이 출력 상한에서 잘렸습니다.', 'truncated');
      if (choice.finish_reason === 'content_filter') throw new ProviderError('제공자의 콘텐츠 필터가 번역을 거절했습니다.', 'refusal');
      const items = parseItems(choice.message?.content ?? '');
      return {
        items,
        usage: { inputTokens: res.usage?.prompt_tokens ?? 0, outputTokens: res.usage?.completion_tokens ?? 0 },
      };
    }
  }
}

function jsonHint(mode: JsonMode): string {
  if (mode === 'json_schema') return '';
  return '\n\nRespond with JSON only, in exactly this shape: {"items":[{"id":"...","text":"..."}]}. No markdown fences, no commentary.';
}

/** 코드 펜스나 앞뒤 잡음을 걷어내고 {items:[…]} 를 꺼낸다. */
export function parseItems(content: string): { id: string; text: string }[] {
  let s = content.trim();
  const fence = s.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) s = fence[1]!.trim();
  if (!s.startsWith('{')) {
    const start = s.indexOf('{');
    const end = s.lastIndexOf('}');
    if (start >= 0 && end > start) s = s.slice(start, end + 1);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(s);
  } catch {
    throw new ProviderError('응답이 JSON 이 아닙니다.', 'bad-response');
  }
  const items = (parsed as { items?: unknown }).items;
  if (!Array.isArray(items)) throw new ProviderError('응답에 items 배열이 없습니다.', 'bad-response');
  return items
    .filter((it): it is { id: string; text: string } => typeof it?.id === 'string' && typeof it?.text === 'string')
    .map((it) => ({ id: it.id, text: it.text }));
}

function httpError(res: Response, detail: string): ProviderError {
  const s = res.status;
  if (s === 401) return new ProviderError('API 키가 올바르지 않습니다(401).', 'auth');
  if (s === 403) return new ProviderError('이 키로는 요청할 권한이 없습니다(403).', 'auth');
  if (s === 404) return new ProviderError(`주소나 모델을 찾을 수 없습니다(404). ${detail}`.trim(), 'not-found');
  if (s === 429) {
    const ra = res.headers.get('retry-after');
    return new ProviderError('요청 한도를 넘었습니다(429). 잠시 뒤 다시 시도하세요.', 'rate-limit', ra ? Number(ra) * 1000 : undefined);
  }
  if (s >= 500) return new ProviderError(`제공자 서버 오류 ${s}.`, 'server');
  return new ProviderError(`API 오류 ${s}: ${detail}`, 'unknown');
}
