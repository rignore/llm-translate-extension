// 제공자 프리셋(설계서 §5.5). 옵션 페이지의 「제공자 추가」 목록이다.
// 기본 모델명은 바뀔 수 있으므로 추가 뒤 「모델 목록 불러오기」로 확인하는 것을 권한다.
import type { JsonMode, ProviderConfig, ProviderKind } from './settings';

export interface ProviderPreset {
  id: string;
  name: string;
  kind: ProviderKind;
  baseUrl: string;
  defaultModel: string;
  jsonMode: JsonMode;
  /** 로컬 런타임처럼 키 없이 동작하는 제공자 */
  keyOptional?: boolean;
  /** 이 제공자에 알맞은 동시 요청 수. 없으면 「성능」의 동시 요청 수를 쓴다. */
  concurrency?: number;
  hint: string;
}

export const PRESETS: ProviderPreset[] = [
  {
    id: 'anthropic',
    name: 'Anthropic',
    kind: 'anthropic',
    baseUrl: '',
    defaultModel: 'claude-opus-5-5',
    jsonMode: 'json_schema',
    hint: '기본 주소 api.anthropic.com. 프록시를 쓸 때만 주소를 입력합니다.',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    kind: 'openai-compatible',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    jsonMode: 'json_schema',
    hint: 'platform.openai.com 에서 발급한 키.',
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    kind: 'openai-compatible',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.0-flash',
    jsonMode: 'json_schema',
    hint: 'Gemini 의 OpenAI 호환 엔드포인트. AI Studio 키를 씁니다.',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    kind: 'openai-compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    jsonMode: 'json_object',
    hint: 'json_schema 를 지원하지 않아 json_object 모드로 보냅니다.',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    kind: 'openai-compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openai/gpt-4o-mini',
    jsonMode: 'json_schema',
    hint: '모델명은 "제공자/모델" 형식. 모델 목록 불러오기로 확인하세요.',
  },
  {
    id: 'groq',
    name: 'Groq',
    kind: 'openai-compatible',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
    jsonMode: 'json_object',
    hint: '무료 티어는 분당 한도가 낮습니다. 초당 요청 상한을 1~2 로 두세요.',
  },
  {
    id: 'ollama',
    name: 'Ollama (로컬)',
    kind: 'openai-compatible',
    baseUrl: 'http://localhost:11434/v1',
    defaultModel: 'llama3.1',
    jsonMode: 'json_object',
    keyOptional: true,
    concurrency: 1,
    hint: 'ollama serve 가 떠 있어야 합니다. 키는 비워 둡니다. 로컬 모델은 한 번에 하나씩 처리합니다(동시 1).',
  },
  {
    id: 'claude-code-bridge',
    name: 'Claude Code (로컬 브리지)',
    kind: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:8787/v1',
    defaultModel: 'claude-code',
    jsonMode: 'json_schema',
    keyOptional: true,
    concurrency: 6,
    hint: 'Claude 구독으로 번역합니다. `npm run bridge`(또는 `npm run bridge:autostart`)로 브리지를 띄우고 `claude login` 이 되어 있어야 합니다. 배치 하나에 5초 안팎이 걸려 6개를 동시에 보냅니다. 구독 사용량을 씁니다.',
  },
  {
    id: 'codex-bridge',
    name: 'Codex (로컬 브리지)',
    kind: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:8787/v1',
    defaultModel: 'codex',
    jsonMode: 'json_schema',
    keyOptional: true,
    concurrency: 6,
    hint: 'ChatGPT 구독(Codex)으로 번역합니다. `npm run bridge`(또는 `npm run bridge:autostart`)로 브리지를 띄우고 `codex login` 이 되어 있어야 합니다. 모델은 codex:<모델명> 으로 지정할 수 있습니다. 6개를 동시에 보내고 구독 사용량을 씁니다.',
  },
  {
    id: 'lmstudio',
    name: 'LM Studio (로컬)',
    kind: 'openai-compatible',
    baseUrl: 'http://localhost:1234/v1',
    defaultModel: '',
    jsonMode: 'json_schema',
    keyOptional: true,
    concurrency: 1,
    hint: 'LM Studio 의 로컬 서버를 켜고 모델 목록 불러오기로 모델을 고르세요.',
  },
];

export function presetById(id: string): ProviderPreset | undefined {
  return PRESETS.find((p) => p.id === id);
}

/** 실제로 쓸 동시 요청 수: 제공자 설정 → 프리셋 → 「성능」 전체 값 순서. 1~10 으로 자른다. */
export function effectiveConcurrency(config: ProviderConfig, fallback: number): number {
  const own = config.concurrency;
  const preset = config.presetId ? presetById(config.presetId)?.concurrency : undefined;
  const n = Number.isFinite(own) && own! > 0 ? own! : preset ?? fallback;
  return Math.max(1, Math.min(10, Math.round(n)));
}

export function configFromPreset(preset: ProviderPreset, existingIds: string[]): ProviderConfig {
  let id = preset.id;
  let n = 2;
  while (existingIds.includes(id)) id = `${preset.id}-${n++}`;
  return {
    id,
    kind: preset.kind,
    name: preset.name,
    baseUrl: preset.baseUrl,
    model: preset.defaultModel,
    jsonMode: preset.jsonMode,
    presetId: preset.id,
  };
}

/** base URL 에서 호스트 권한 패턴을 만든다. 예: https://api.openai.com/v1 → https://api.openai.com/* */
export function originPattern(baseUrl: string): string | null {
  try {
    const u = new URL(baseUrl.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return `${u.protocol}//${u.host}/*`;
  } catch {
    return null;
  }
}
