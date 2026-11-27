import { describe, expect, it } from 'vitest';
import { buildExplainSystem, buildExplainUser, parseExplanation } from '@/background/explain';
import { OpenAICompatibleProvider } from '@/background/providers/openai-compatible';

describe('parseExplanation', () => {
  it('세 칸으로 나눈다', () => {
    const r = parseExplanation('[MEANING] 검색한 문단의 순서를 다시 매기는 일이다.\n[IN_CONTEXT] 이 논문에서는 파이프라인의 다섯 번째 단계다.\n[EXAMPLE] 질문과 가장 관련 깊은 문단을 맨 위로 올린다.');
    expect(r).toEqual({
      meaning: '검색한 문단의 순서를 다시 매기는 일이다.',
      inContext: '이 논문에서는 파이프라인의 다섯 번째 단계다.',
      example: '질문과 가장 관련 깊은 문단을 맨 위로 올린다.',
    });
  });
  it('예시가 없으면 example 칸을 비운다', () => {
    const r = parseExplanation('[MEANING] 뜻.\n[IN_CONTEXT] 문맥.');
    expect(r.example).toBeUndefined();
    expect(r.inContext).toBe('문맥.');
  });
  it('표시 뒤 콜론과 여러 줄 내용도 읽는다', () => {
    const r = parseExplanation('[MEANING]: 첫 줄\n둘째 줄\n[IN_CONTEXT]: 문맥');
    expect(r.meaning).toBe('첫 줄\n둘째 줄');
    expect(r.inContext).toBe('문맥');
  });
  it('형식을 어기면 전체를 「이 글에서」 칸에 넣는다', () => {
    expect(parseExplanation('그냥 설명한 문장입니다.')).toEqual({ meaning: '', inContext: '그냥 설명한 문장입니다.' });
  });
});

describe('설명 프롬프트', () => {
  it('대상 언어와 형식 표시를 넣는다', () => {
    const s = buildExplainSystem('ko');
    expect(s).toContain('Korean');
    expect(s).toContain('[MEANING]');
    expect(s).toContain('[IN_CONTEXT]');
  });
  it('문맥(제목·절·문단·다른 언어판·선택)을 순서대로 넣고 긴 문단은 자른다', () => {
    const u = buildExplainUser('passage reranking', {
      pageTitle: 'AutoRAG',
      section: '2 RAG Techniques',
      paragraph: '이 절에서는 ... passage reranking ...',
      counterpart: 'x'.repeat(5000),
    });
    expect(u.indexOf('Document title: AutoRAG')).toBeLessThan(u.indexOf('Section: 2 RAG Techniques'));
    expect(u).toContain('Paragraph containing the selection:\n이 절에서는');
    expect(u.endsWith('Selected text:\npassage reranking')).toBe(true);
    expect(u.length).toBeLessThan(2600);
  });
  it('빈 문맥은 줄을 만들지 않는다', () => {
    expect(buildExplainUser('word', { pageTitle: '' })).toBe('Selected text:\nword');
  });
});

describe('OpenAI 호환 complete', () => {
  it('JSON 강제 없이 평문을 받고 사용량을 돌려준다', async () => {
    const calls: any[] = [];
    const f = (async (_url: string, init: RequestInit = {}) => {
      calls.push(JSON.parse(init.body as string));
      return new Response(JSON.stringify({ choices: [{ message: { content: ' [MEANING] 뜻 ' } }], usage: { prompt_tokens: 7, completion_tokens: 3 } }), { status: 200 });
    }) as unknown as typeof fetch;
    const p = new OpenAICompatibleProvider({ id: 'x', kind: 'openai-compatible', name: 'X', baseUrl: 'http://127.0.0.1:8787/v1', model: 'claude-code:haiku' }, [], f);
    const r = await p.complete({ system: 'S', user: 'U', maxTokens: 100 });
    expect(r).toEqual({ text: '[MEANING] 뜻', usage: { inputTokens: 7, outputTokens: 3 } });
    expect(calls[0].response_format).toBeUndefined();
    expect(calls[0].messages).toEqual([{ role: 'system', content: 'S' }, { role: 'user', content: 'U' }]);
  });
});
