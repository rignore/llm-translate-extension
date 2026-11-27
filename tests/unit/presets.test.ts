import { describe, expect, it } from 'vitest';
import { PRESETS, configFromPreset, originPattern, presetById, effectiveConcurrency } from '@/shared/presets';

describe('presets', () => {
  it('프리셋 id 가 겹치지 않고 OpenAI 호환은 base URL 이 /v1 계열로 끝난다', () => {
    const ids = PRESETS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const p of PRESETS.filter((p) => p.kind === 'openai-compatible')) expect(p.baseUrl).toMatch(/^https?:\/\/.+\/(v1|openai)$/);
  });
  it('같은 프리셋을 두 번 추가하면 id 에 번호가 붙는다', () => {
    const p = presetById('openai')!;
    const a = configFromPreset(p, ['anthropic-default']);
    const b = configFromPreset(p, ['anthropic-default', a.id]);
    expect(a.id).toBe('openai');
    expect(b.id).toBe('openai-2');
    expect(b.jsonMode).toBe('json_schema');
  });
  it('originPattern 은 호스트 단위 패턴을 만든다', () => {
    expect(originPattern('https://api.openai.com/v1')).toBe('https://api.openai.com/*');
    expect(originPattern('http://localhost:11434/v1/')).toBe('http://localhost:11434/*');
    expect(originPattern('ftp://x')).toBeNull();
    expect(originPattern('not a url')).toBeNull();
  });
});

describe('effectiveConcurrency', () => {
  const base = { id: 'x', kind: 'openai-compatible' as const, name: 'X', model: 'm' };
  it('제공자 설정 → 프리셋 → 전체 값 순서로 고른다', () => {
    expect(effectiveConcurrency({ ...base, presetId: 'claude-code-bridge' }, 4)).toBe(6);
    expect(effectiveConcurrency({ ...base, presetId: 'codex-bridge' }, 2)).toBe(6);
    expect(effectiveConcurrency({ ...base, presetId: 'ollama' }, 4)).toBe(1);
    expect(effectiveConcurrency({ ...base, presetId: 'openai' }, 4)).toBe(4);
    expect(effectiveConcurrency(base, 3)).toBe(3);
    expect(effectiveConcurrency({ ...base, presetId: 'claude-code-bridge', concurrency: 3 }, 4)).toBe(3);
  });
  it('1~10 으로 자른다', () => {
    expect(effectiveConcurrency({ ...base, concurrency: 50 }, 4)).toBe(10);
    expect(effectiveConcurrency({ ...base, concurrency: 0 }, 0)).toBe(1);
  });
});
