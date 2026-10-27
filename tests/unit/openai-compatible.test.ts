import { describe, expect, it } from 'vitest';
import { OpenAICompatibleProvider, parseItems } from '@/background/providers/openai-compatible';
import type { ProviderConfig } from '@/shared/settings';

const cfg: ProviderConfig = { id: 'x', kind: 'openai-compatible', name: 'X', baseUrl: 'https://api.example.com/v1/', model: 'm', jsonMode: 'json_schema' };

function fakeFetch(handler: (url: string, init: RequestInit) => { status: number; body: unknown; headers?: Record<string, string> }) {
  const calls: { url: string; body: any; headers: Record<string, string> }[] = [];
  const f = (async (url: string, init: RequestInit = {}) => {
    const r = handler(url, init);
    calls.push({ url, body: init.body ? JSON.parse(init.body as string) : null, headers: (init.headers as Record<string, string>) ?? {} });
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json', ...(r.headers ?? {}) } });
  }) as unknown as typeof fetch;
  return { f, calls };
}

const chatOk = (content: string) => ({ status: 200, body: { choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } } });

describe('OpenAICompatibleProvider', () => {
  it('끝 슬래시를 정리하고 Bearer 키를 번갈아 보낸다', async () => {
    const { f, calls } = fakeFetch(() => chatOk('{"items":[{"id":"1","text":"안녕"}]}'));
    const p = new OpenAICompatibleProvider(cfg, ['k1', 'k2'], f);
    await p.translateBatch({ systemPrompt: 'S', items: [{ id: '1', text: 'Hi' }] }, new AbortController().signal);
    await p.translateBatch({ systemPrompt: 'S', items: [{ id: '1', text: 'Hi' }] }, new AbortController().signal);
    expect(calls[0]!.url).toBe('https://api.example.com/v1/chat/completions');
    expect(calls[0]!.headers.authorization).toBe('Bearer k1');
    expect(calls[1]!.headers.authorization).toBe('Bearer k2');
    expect(calls[0]!.body.response_format.type).toBe('json_schema');
  });

  it('키가 없으면 Authorization 헤더를 보내지 않는다(로컬 런타임)', async () => {
    const { f, calls } = fakeFetch(() => chatOk('{"items":[]}'));
    await new OpenAICompatibleProvider(cfg, [], f).translateBatch({ systemPrompt: 'S', items: [] }, new AbortController().signal);
    expect(calls[0]!.headers.authorization).toBeUndefined();
  });

  it('json_schema 를 거부하면 json_object 로, 그것도 거부하면 none 으로 내린다', async () => {
    const { f, calls } = fakeFetch((_u, init) => {
      const body = JSON.parse(init.body as string);
      if (body.response_format) return { status: 400, body: { error: { message: 'response_format is not supported' } } };
      return chatOk('```json\n{"items":[{"id":"1","text":"안녕"}]}\n```');
    });
    const p = new OpenAICompatibleProvider(cfg, ['k'], f);
    const r = await p.translateBatch({ systemPrompt: 'S', items: [{ id: '1', text: 'Hi' }] }, new AbortController().signal);
    expect(r.items).toEqual([{ id: '1', text: '안녕' }]);
    expect(calls.map((c) => c.body.response_format?.type ?? 'none')).toEqual(['json_schema', 'json_object', 'none']);
    // 다음 요청부터는 바로 none 으로 보낸다
    await p.translateBatch({ systemPrompt: 'S', items: [{ id: '1', text: 'Hi' }] }, new AbortController().signal);
    expect(calls[3]!.body.response_format).toBeUndefined();
    expect(calls[3]!.body.messages[0].content).toContain('Respond with JSON only');
  });

  it('HTTP 상태를 사용자 문장과 종류로 바꾼다', async () => {
    const mk = (status: number, headers?: Record<string, string>) => new OpenAICompatibleProvider(cfg, ['k'], fakeFetch(() => ({ status, body: { error: { message: 'x' } }, headers })).f);
    const run = (p: OpenAICompatibleProvider) => p.translateBatch({ systemPrompt: 'S', items: [] }, new AbortController().signal);
    await expect(run(mk(401))).rejects.toMatchObject({ kind: 'auth' });
    await expect(run(mk(404))).rejects.toMatchObject({ kind: 'not-found' });
    await expect(run(mk(429, { 'retry-after': '7' }))).rejects.toMatchObject({ kind: 'rate-limit', retryAfterMs: 7000 });
    await expect(run(mk(503))).rejects.toMatchObject({ kind: 'server' });
  });

  it('finish_reason length 는 truncated, content_filter 는 refusal', async () => {
    const mk = (reason: string) => new OpenAICompatibleProvider(cfg, ['k'], fakeFetch(() => ({ status: 200, body: { choices: [{ message: { content: '{}' }, finish_reason: reason }] } })).f);
    await expect(mk('length').translateBatch({ systemPrompt: 'S', items: [] }, new AbortController().signal)).rejects.toMatchObject({ kind: 'truncated' });
    await expect(mk('content_filter').translateBatch({ systemPrompt: 'S', items: [] }, new AbortController().signal)).rejects.toMatchObject({ kind: 'refusal' });
  });

  it('모델 목록을 정렬해 돌려준다', async () => {
    const { f, calls } = fakeFetch(() => ({ status: 200, body: { data: [{ id: 'b' }, { id: 'a' }] } }));
    expect(await new OpenAICompatibleProvider(cfg, ['k'], f).listModels()).toEqual(['a', 'b']);
    expect(calls[0]!.url).toBe('https://api.example.com/v1/models');
  });

  it('base URL 이 없으면 not-found 오류', async () => {
    const p = new OpenAICompatibleProvider({ ...cfg, baseUrl: '' }, ['k'], fakeFetch(() => chatOk('')).f);
    const r = await p.testConnection();
    expect(r.ok).toBe(false);
    expect(r.message).toContain('base URL');
  });
});

describe('parseItems', () => {
  it('코드 펜스와 앞뒤 잡음을 걷어낸다', () => {
    expect(parseItems('Here you go:\n```json\n{"items":[{"id":"a","text":"b"}]}\n```')).toEqual([{ id: 'a', text: 'b' }]);
    expect(parseItems('Sure! {"items":[{"id":"a","text":"b"}]} done')).toEqual([{ id: 'a', text: 'b' }]);
  });
  it('JSON 이 아니면 bad-response', () => {
    expect(() => parseItems('nope')).toThrowError(/JSON/);
    expect(() => parseItems('{"foo":1}')).toThrowError(/items/);
  });
});
