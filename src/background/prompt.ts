// 프롬프트 조립기(설계서 §5.4). 템플릿의 플레이스홀더를 채운다.
import { langName, type Settings } from '@/shared/settings';

export interface PromptContext {
  pageTitle?: string;
}

export function buildSystemPrompt(settings: Settings, targetLang: string, ctx: PromptContext): string {
  const title =
    settings.sendPageTitle && ctx.pageTitle?.trim()
      ? `\nPage title, for context only (do not output it): ${ctx.pageTitle.trim()}\n`
      : '';
  const glossaryLines = settings.glossary
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.includes('='));
  const glossary =
    glossaryLines.length > 0
      ? `\nRequired terminology (source = ${langName(targetLang)}):\n${glossaryLines.map((l) => `- ${l}`).join('\n')}\n`
      : '';
  return settings.promptTemplate
    .replaceAll('{{from}}', langName(settings.sourceLang))
    .replaceAll('{{to}}', langName(targetLang))
    .replaceAll('{{title}}', title)
    .replaceAll('{{glossary}}', glossary)
    .trim();
}

/** 구조화 출력 스키마. 요청과 같은 id 를 가진 항목 목록만 받는다. */
export const RESULT_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          text: { type: 'string' },
        },
        required: ['id', 'text'],
        additionalProperties: false,
      },
    },
  },
  required: ['items'],
  additionalProperties: false,
} as const;

export function buildUserMessage(items: { id: string; text: string }[]): string {
  return JSON.stringify({ items });
}
