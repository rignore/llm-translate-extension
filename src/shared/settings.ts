// 설정 스키마·기본값·저장소 접근.
// API 키는 여기 Settings에 넣지 않는다. 키는 Secrets로 분리해 서비스 워커만 읽는다.
import { DEFAULT_PROMPT_TEMPLATE } from './prompt-defaults';
import type { SiteRule } from './site-rules';

export type ProviderKind = 'anthropic' | 'openai-compatible';
/** OpenAI 호환 제공자가 JSON 응답을 강제하는 방식. 제공자가 거부하면 어댑터가 한 단계씩 내린다. */
export type JsonMode = 'json_schema' | 'json_object' | 'none';

export interface ProviderConfig {
  id: string;
  kind: ProviderKind;
  name: string;
  /** 비우면 제공자 기본 주소. Anthropic 은 프록시용, OpenAI 호환은 필수(끝이 /v1). */
  baseUrl?: string;
  model: string;
  jsonMode?: JsonMode;
  presetId?: string;
  /** 이 제공자만의 동시 요청 수. 비우면 프리셋 값, 프리셋에도 없으면 「성능」의 동시 요청 수. */
  concurrency?: number;
}

export type DisplayMode = 'bilingual' | 'translation-only';
export type TranslateScope = 'main' | 'full';
export type CacheMode = 'persistent' | 'session' | 'off';
export type StylePreset = 'default' | 'underline' | 'background' | 'dim-original' | 'custom';

export interface Settings {
  version: 1;
  activeProviderId: string;
  providers: ProviderConfig[];
  targetLang: string;
  sourceLang: 'auto' | string;
  displayMode: DisplayMode;
  sendPageTitle: boolean;
  promptTemplate: string;
  /** "원어 = 역어" 한 줄에 하나. 비우면 프롬프트에 들어가지 않는다. */
  glossary: string;
  batchMaxChars: number;
  batchMaxItems: number;
  concurrency: number;
  requestsPerSecond: number;
  /** persistent: 디스크(50 MB, 오래된 것부터 삭제) · session: 브라우저를 닫을 때까지 · off: 사용 안 함 */
  cacheMode: CacheMode;
  stylePreset: StylePreset;
  /** stylePreset 이 custom 일 때 페이지에 넣을 CSS. 선택자 예: [data-llmt-role="translation"] */
  customCss: string;
  siteRules: SiteRule[];
  /** 보조키를 누른 채 문단에 마우스를 올리면 그 문단만 번역 */
  hoverEnabled: boolean;
  hoverKey: 'Shift' | 'Alt' | 'Control' | 'Meta';
  /** 텍스트를 드래그하면 번역 버튼을 띄움 */
  selectionEnabled: boolean;
  /** 화면 근처만이 아니라 페이지 전체 문단을 번역 시작과 동시에 보낸다. 빠르지만 읽지 않을 부분까지 번역한다. */
  eagerTranslate: boolean;
}

/** 제공자별 비밀값. storage.local 의 'secrets' 키에만 저장하고 서비스 워커만 읽는다. */
export interface Secrets {
  [providerId: string]: { apiKeys: string[] };
}

export const ANTHROPIC_PROVIDER_ID = 'anthropic-default';

export const DEFAULT_SETTINGS: Settings = {
  version: 1,
  activeProviderId: ANTHROPIC_PROVIDER_ID,
  providers: [
    {
      id: ANTHROPIC_PROVIDER_ID,
      kind: 'anthropic',
      name: 'Anthropic',
      model: 'claude-opus-5-5',
      jsonMode: 'json_schema',
      presetId: 'anthropic',
    },
  ],
  targetLang: 'ko',
  sourceLang: 'auto',
  displayMode: 'bilingual',
  sendPageTitle: true,
  promptTemplate: DEFAULT_PROMPT_TEMPLATE,
  glossary: '',
  batchMaxChars: 1500,
  batchMaxItems: 20,
  concurrency: 4,
  requestsPerSecond: 5,
  cacheMode: 'persistent',
  stylePreset: 'default',
  customCss: '',
  siteRules: [],
  hoverEnabled: false,
  hoverKey: 'Shift',
  selectionEnabled: true,
  eagerTranslate: false,
};

const SETTINGS_KEY = 'settings';
const SECRETS_KEY = 'secrets';

export async function loadSettings(): Promise<Settings> {
  const raw = await browser.storage.local.get(SETTINGS_KEY);
  const stored = raw[SETTINGS_KEY] as Partial<Settings> | undefined;
  if (!stored) return structuredClone(DEFAULT_SETTINGS);
  return { ...structuredClone(DEFAULT_SETTINGS), ...stored };
}

export async function saveSettings(settings: Settings): Promise<void> {
  await browser.storage.local.set({ [SETTINGS_KEY]: settings });
}

export async function loadSecrets(): Promise<Secrets> {
  const raw = await browser.storage.local.get(SECRETS_KEY);
  return (raw[SECRETS_KEY] as Secrets | undefined) ?? {};
}

export async function saveSecrets(secrets: Secrets): Promise<void> {
  await browser.storage.local.set({ [SECRETS_KEY]: secrets });
}

/** 키 값을 노출하지 않고 "저장됨 여부 + 끝 4자리"만 돌려준다. 옵션 페이지 표시용. */
export interface KeyStatus {
  count: number;
  last4: string[];
}

export function describeKeys(keys: string[] | undefined): KeyStatus {
  const list = keys ?? [];
  return { count: list.length, last4: list.map((k) => k.slice(-4)) };
}

/** 쉼표로 구분한 키 문자열을 배열로. 빈 항목은 버린다. */
export function parseKeyInput(input: string): string[] {
  return input
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export const LANG_NAMES: Record<string, string> = {
  auto: 'the source language (detect it)',
  ko: 'Korean',
  en: 'English',
  ja: 'Japanese',
  zh: 'Chinese',
  de: 'German',
  fr: 'French',
  es: 'Spanish',
};

export function langName(code: string): string {
  return LANG_NAMES[code] ?? code;
}
