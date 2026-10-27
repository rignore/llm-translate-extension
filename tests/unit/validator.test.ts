import { describe, expect, it } from 'vitest';
import { validateBatch } from '@/background/validator';
import { buildSystemPrompt } from '@/background/prompt';
import { DEFAULT_SETTINGS } from '@/shared/settings';

describe('validateBatch', () => {
  const req = [
    { id: 'b1', text: 'See <1>docs</1>.' },
    { id: 'b2', text: 'Plain' },
    { id: 'b3', text: 'Run <1/> now' },
  ];

  it('id 와 태그 서명이 맞는 항목만 통과시킨다', () => {
    const { ok, bad } = validateBatch(req, [
      { id: 'b1', text: '<1>문서</1>를 보세요.' },
      { id: 'b2', text: '평문' },
      { id: 'b3', text: '지금 실행' },
    ]);
    expect(ok.map((i) => i.id)).toEqual(['b1', 'b2']);
    expect(bad).toEqual([{ id: 'b3', reason: '번호 태그가 보존되지 않음' }]);
  });

  it('빠진 항목·빈 번역·짝이 어긋난 태그를 잡는다', () => {
    const { ok, bad } = validateBatch(req, [
      { id: 'b1', text: '</1>문서<1>' },
      { id: 'b2', text: '   ' },
    ]);
    expect(ok).toEqual([]);
    expect(bad.map((b) => b.id)).toEqual(['b1', 'b2', 'b3']);
  });
});

describe('buildSystemPrompt', () => {
  it('플레이스홀더를 채우고 제목·용어집을 조건부로 넣는다', () => {
    const s = { ...DEFAULT_SETTINGS, glossary: 'transformer = 트랜스포머\nbad line' };
    const p = buildSystemPrompt(s, 'ko', { pageTitle: 'Attention Is All You Need' });
    expect(p).toContain('into Korean');
    expect(p).toContain('Attention Is All You Need');
    expect(p).toContain('- transformer = 트랜스포머');
    expect(p).not.toContain('bad line');
    expect(p).not.toContain('{{');
    const q = buildSystemPrompt({ ...s, sendPageTitle: false, glossary: '' }, 'ko', { pageTitle: 'T' });
    expect(q).not.toContain('Page title');
    expect(q).not.toContain('terminology');
  });
});
