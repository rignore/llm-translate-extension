import { describe, expect, it } from 'vitest';
import { PRESETS, configFromPreset, originPattern, presetById } from '@/shared/presets';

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
