// 선택 영역 설명 요청을 LLM 에 보낸다. 번역 큐(Scheduler)와 따로 1회성으로 처리한다.
// 번역은 여러 문단을 묶어 보내지만, 설명은 사용자가 카드를 보며 기다리므로 바로 보내야 하기 때문이다.
import { clip, MAX_CONTEXT_CHARS, MAX_SELECTION_CHARS, type ExplainContext, type Explanation } from '@/shared/explain';
import { langName, type Settings } from '@/shared/settings';
import type { Provider } from './providers/types';
import { recordUsage } from './usage';

const MAX_OUTPUT_TOKENS = 1024;
const CACHE_PREFIX = 'explain:';

/** 답 형식 표시. 모델이 이 표시로 시작하는 줄 3개를 쓰고, 서비스 워커가 그 줄을 나눠 카드 칸에 넣는다. */
const TAG = { meaning: '[MEANING]', inContext: '[IN_CONTEXT]', example: '[EXAMPLE]' } as const;

export function buildExplainSystem(targetLang: string): string {
  const lang = langName(targetLang);
  return `You help a reader understand a passage they selected on a web page or in a paper. Write in ${lang}.

Answer in exactly this plain-text format, with no markdown and nothing before or after:
${TAG.meaning} <1-2 sentences: the general meaning of the selected text>
${TAG.inContext} <1-2 sentences: what it means or what role it plays in this document, based on the context>
${TAG.example} <one short concrete example>

Rules:
- Omit the ${TAG.example} line entirely when an example would not help (for example, when the selection is a full sentence whose claim is already clear).
- If the selection is a sentence or longer, ${TAG.meaning} restates its claim in plain words instead of defining a term.
- Keep technical terms, model, algorithm, tool and dataset names in their original form.
- Use only the given context and well-established general knowledge. Do not invent details about this document that the context does not support.
- Write plainly with short sentences and active voice.`;
}

export function buildExplainUser(selection: string, ctx: ExplainContext): string {
  const lines: string[] = [];
  const title = clip(ctx.pageTitle, 200);
  if (title) lines.push(`Document title: ${title}`);
  const section = clip(ctx.section, 200);
  if (section) lines.push(`Section: ${section}`);
  const paragraph = clip(ctx.paragraph, MAX_CONTEXT_CHARS);
  if (paragraph) lines.push(`Paragraph containing the selection:\n${paragraph}`);
  const counterpart = clip(ctx.counterpart, MAX_CONTEXT_CHARS);
  if (counterpart) lines.push(`The same paragraph in the other language (original or translation):\n${counterpart}`);
  lines.push(`Selected text:\n${clip(selection, MAX_SELECTION_CHARS) ?? ''}`);
  return lines.join('\n\n');
}

/** 모델 답을 세 칸으로 나눈다. 형식을 어겼으면 전체를 「이 글에서」 칸에 넣는다. */
export function parseExplanation(text: string): Omit<Explanation, 'cached'> {
  const grab = (tag: string): string | undefined => {
    const others = Object.values(TAG).filter((t) => t !== tag).map(escapeRe).join('|');
    const m = text.match(new RegExp(`${escapeRe(tag)}\\s*:?\\s*([\\s\\S]*?)(?=${others}|$)`));
    return m?.[1]?.trim() || undefined;
  };
  const meaning = grab(TAG.meaning);
  const inContext = grab(TAG.inContext);
  const example = grab(TAG.example);
  if (!meaning && !inContext) return { meaning: '', inContext: text.trim() };
  return { meaning: meaning ?? '', inContext: inContext ?? '', ...(example ? { example } : {}) };
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function cacheKey(provider: Provider, targetLang: string, system: string, user: string): Promise<string> {
  const raw = [provider.config.id, provider.config.model, targetLang, system, user].join('\u0000');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
  return CACHE_PREFIX + [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 설명을 만든다. 같은 선택·문맥·모델이면 브라우저를 닫기 전까지 캐시(storage.session)에서 돌려준다. */
export async function explain(provider: Provider, settings: Settings, selection: string, ctx: ExplainContext): Promise<Explanation> {
  const system = buildExplainSystem(settings.targetLang);
  const user = buildExplainUser(selection, ctx);
  const useCache = settings.cacheMode !== 'off';
  const key = await cacheKey(provider, settings.targetLang, system, user);
  if (useCache) {
    const hit = (await browser.storage.session.get(key))[key] as Omit<Explanation, 'cached'> | undefined;
    if (hit) return { ...hit, cached: true };
  }
  const res = await provider.complete({ system, user, maxTokens: MAX_OUTPUT_TOKENS });
  if (res.usage) void recordUsage(provider.config.id, provider.config.model, res.usage.inputTokens, res.usage.outputTokens).catch(() => {});
  const parsed = parseExplanation(res.text);
  if (useCache) await browser.storage.session.set({ [key]: parsed }).catch(() => {});
  return { ...parsed, cached: false };
}
