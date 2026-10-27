import { describe, expect, it } from 'vitest';
import { findRule, globToRegExp, parseSelectorList, sitePatternFor, toMatchPattern } from '@/shared/site-rules';
import { collectBlocks } from '@/content/scanner';

describe('site rules', () => {
  it('글롭이 URL 에 맞는지 본다', () => {
    expect(globToRegExp('https://news.ycombinator.com/*').test('https://news.ycombinator.com/item?id=1')).toBe(true);
    expect(globToRegExp('*://*.wikipedia.org/wiki/*').test('https://en.wikipedia.org/wiki/Cat')).toBe(true);
    expect(globToRegExp('https://example.com/*').test('https://example.org/')).toBe(false);
    expect(globToRegExp('https://a.com/x?y=1').test('https://a.com/x?y=1')).toBe(true);
  });
  it('먼저 맞는 규칙을 고른다', () => {
    const rules = [
      { match: 'https://a.com/admin/*', mode: 'never' as const },
      { match: 'https://a.com/*', mode: 'always' as const },
    ];
    expect(findRule(rules, 'https://a.com/admin/x')?.mode).toBe('never');
    expect(findRule(rules, 'https://a.com/post')?.mode).toBe('always');
    expect(findRule(rules, 'https://b.com/')).toBeUndefined();
  });
  it('사이트 패턴과 크롬 match pattern 을 만든다', () => {
    expect(sitePatternFor('https://news.ycombinator.com/item?id=1')).toBe('https://news.ycombinator.com/*');
    expect(sitePatternFor('chrome://extensions')).toBeNull();
    expect(toMatchPattern('https://a.com/*')).toBe('https://a.com/*');
    expect(toMatchPattern('*://*.wikipedia.org/wiki/*')).toBe('*://*.wikipedia.org/wiki/*');
    expect(toMatchPattern('http://127.0.0.1:8080/*')).toBe('http://127.0.0.1:8080/*');
    expect(toMatchPattern('https://a.com')).toBe('https://a.com/*');
    expect(toMatchPattern('a.com/*')).toBeNull();
  });
  it('선택자 목록은 쉼표·줄바꿈으로 나눈다', () => {
    expect(parseSelectorList('.a, .b\n#c ')).toEqual(['.a', '.b', '#c']);
  });
});

describe('scanner include/exclude', () => {
  it('포함 선택자 안만, 제외 선택자 밖만 잡는다', () => {
    document.body.innerHTML = `
      <main>
        <div class="comment"><p>Comment one</p><p class="reply">Reply text</p></div>
        <div class="sidebar"><p>Sidebar text</p></div>
      </main>`;
    const texts = collectBlocks({ scope: 'main', targetLang: 'ko', include: ['.comment'], exclude: ['.reply'] }).map((b) => b.text);
    expect(texts).toEqual(['Comment one']);
  });
  it('포함 선택자에 맞는 요소가 없으면 아무것도 잡지 않는다', () => {
    document.body.innerHTML = `<main><p>Body</p></main>`;
    expect(collectBlocks({ scope: 'main', targetLang: 'ko', include: ['.nothing'] })).toEqual([]);
  });
});
