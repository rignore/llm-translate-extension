import { beforeAll, describe, expect, it } from 'vitest';
import path from 'node:path';

const fakes = path.resolve(__dirname, '../e2e/fakes');
let bridge: typeof import('../../tools/bridge/server.mjs');

beforeAll(async () => {
  process.env.LLMT_CLAUDE_CMD = path.join(fakes, 'fake-claude.mjs');
  process.env.LLMT_CODEX_CMD = path.join(fakes, 'fake-codex.mjs');
  bridge = await import('../../tools/bridge/server.mjs');
});

const items = { items: [{ id: 'b1', text: 'Hello <1>world</1>.' }] };
const schema = { type: 'object', properties: { items: { type: 'array' } }, required: ['items'] };
const req = (model: string, extra: Record<string, unknown> = {}) => ({
  model,
  messages: [{ role: 'system', content: 'You translate.' }, { role: 'user', content: JSON.stringify(items) }],
  ...extra,
});

describe('bridge handleChat', () => {
  it('claude-code: json_schema 요청은 structured_output 을 그대로 돌려준다', async () => {
    const r = await bridge.handleChat(req('claude-code', { response_format: { type: 'json_schema', json_schema: { schema } } }));
    expect(r.status).toBe(200);
    const content = JSON.parse(r.body.choices[0].message.content);
    expect(content.items[0].text).toBe('[CC] Hello <1>world</1>.');
    expect(r.body.usage.prompt_tokens).toBe(120);
  });

  it('claude-code: 스키마 없이 부르면 result 텍스트(펜스 포함)를 그대로 돌려준다', async () => {
    const r = await bridge.handleChat(req('claude-code:haiku'));
    expect(r.status).toBe(200);
    expect(r.body.choices[0].message.content).toContain('```json');
  });

  it('codex: 마지막 메시지 파일을 읽어 돌려준다', async () => {
    const r = await bridge.handleChat(req('codex', { response_format: { type: 'json_object' } }));
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body.choices[0].message.content).items[0].text).toBe('[CX] Hello <1>world</1>.');
    expect(r.body.usage.completion_tokens).toBe(60);
  });

  it('codex: 모델 미지원은 400 과 안내 문구', async () => {
    const r = await bridge.handleChat(req('codex:bad-model'));
    expect(r.status).toBe(400);
    expect(r.body.error.message).toContain('--codex-model');
  });

  it('claude-code: 로그인 만료는 400 과 claude login 안내', async () => {
    process.env.FAKE_CLAUDE_AUTH_FAIL = '1';
    try {
      const r = await bridge.handleChat(req('claude-code'));
      expect(r.status).toBe(400);
      expect(r.body.error.message).toContain('claude login');
    } finally {
      delete process.env.FAKE_CLAUDE_AUTH_FAIL;
    }
  });

  it('모르는 모델·빈 메시지는 4xx', async () => {
    expect((await bridge.handleChat(req('gpt-4o'))).status).toBe(404);
    expect((await bridge.handleChat({ model: 'claude-code', messages: [] })).status).toBe(400);
  });
});
