import { describe, expect, it } from 'vitest';
import { looksLikePdfUrl, originPatternOf } from '@/shared/pdf';

describe('looksLikePdfUrl', () => {
  it('PDF 주소를 알아본다', () => {
    expect(looksLikePdfUrl('https://arxiv.org/pdf/2410.20878')).toBe(true);
    expect(looksLikePdfUrl('https://arxiv.org/pdf/2410.20878v1')).toBe(true);
    expect(looksLikePdfUrl('https://example.com/papers/a.PDF?download=1')).toBe(true);
    expect(looksLikePdfUrl('file:///Users/me/Downloads/paper.pdf')).toBe(true);
    expect(looksLikePdfUrl('https://openreview.net/pdf?id=abc')).toBe(true);
  });
  it('일반 페이지는 PDF 로 보지 않는다', () => {
    expect(looksLikePdfUrl('https://arxiv.org/abs/2410.20878')).toBe(false);
    expect(looksLikePdfUrl('https://arxiv.org/html/2410.20878')).toBe(false);
    expect(looksLikePdfUrl('https://example.com/pdf-guide')).toBe(false);
    expect(looksLikePdfUrl('chrome://settings')).toBe(false);
    expect(looksLikePdfUrl('not a url')).toBe(false);
  });
});

describe('originPatternOf', () => {
  it('http(s) 주소의 사이트 권한 패턴', () => {
    expect(originPatternOf('https://arxiv.org/pdf/2410.20878')).toBe('https://arxiv.org/*');
    expect(originPatternOf('http://127.0.0.1:8080/a.pdf')).toBe('http://127.0.0.1/*');
    expect(originPatternOf('file:///a.pdf')).toBeNull();
  });
});
