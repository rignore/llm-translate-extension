import { describe, expect, it } from 'vitest';
import { collectBlocks, looksLikeTarget } from '@/content/scanner';

function page(html: string) {
  document.body.innerHTML = html;
  return document.body;
}

describe('collectBlocks', () => {
  it('문단·제목·리스트·표 셀을 블록으로 잡고 nav·code·hidden·한국어 문단을 뺀다', () => {
    page(`
      <nav><a href="/">Home</a> <a href="/about">About us</a></nav>
      <main>
        <h1>Title here</h1>
        <p>First paragraph with <a href="/x">a link</a>.</p>
        <p>이미 한국어로 쓰인 문단입니다.</p>
        <p hidden>Hidden paragraph</p>
        <pre><code>const x = 1;</code></pre>
        <ul><li>Item one</li><li>Item two <ul><li>Nested item</li></ul></li></ul>
        <table><tr><td>Cell A</td><td>42</td></tr></table>
        <p>12345</p>
      </main>`);
    const blocks = collectBlocks({ scope: 'main', targetLang: 'ko' });
    const texts = blocks.map((b) => b.text);
    expect(texts).toEqual([
      'Title here',
      'First paragraph with <1>a link</1>.',
      'Item one',
      'Item two',
      'Nested item',
      'Cell A',
    ]);
    // 블록 자식과 섞인 "Item two" 는 span 으로 감싸졌다
    const itemTwo = blocks.find((b) => b.text === 'Item two')!;
    expect(itemTwo.element.tagName).toBe('SPAN');
    expect(itemTwo.element.hasAttribute('data-llmt-wrap')).toBe(true);
    // 모든 블록에 id 가 붙는다
    blocks.forEach((b) => expect(b.element.getAttribute('data-llmt-id')).toBe(b.id));
  });

  it('전체 페이지 범위에서는 nav 도 포함한다', () => {
    page(`<nav><a href="/">Home page</a></nav><main><p>Body text</p></main>`);
    const texts = collectBlocks({ scope: 'full', targetLang: 'ko' }).map((b) => b.text);
    expect(texts).toEqual(['<1>Home page</1>', 'Body text']);
  });

  it('이미 id 가 붙은 블록은 다시 잡지 않는다', () => {
    page(`<main><p>One</p><p>Two</p></main>`);
    const first = collectBlocks({ scope: 'main', targetLang: 'ko' });
    const second = collectBlocks({ scope: 'main', targetLang: 'ko' });
    expect(first).toHaveLength(2);
    expect(second).toHaveLength(0);
  });

  it('div 만으로 된 본문도 잡는다', () => {
    page(`<div class="post"><div class="line">Alpha beta</div><div class="line">Gamma delta</div></div>`);
    expect(collectBlocks({ scope: 'main', targetLang: 'ko' }).map((b) => b.text)).toEqual(['Alpha beta', 'Gamma delta']);
  });
});

describe('display: contents 래퍼', () => {
  it('상자 없는 래퍼(checkVisibility=false) 안의 문단도 잡고, display:none 은 계속 뺀다', () => {
    page(`
      <main>
        <div id="wrap" style="display: contents"><div class="rich"><p>Body paragraph one.</p><p>Body paragraph two.</p></div></div>
        <div id="gone" style="display: none"><p>Hidden paragraph.</p></div>
      </main>`);
    // 크롬은 display: contents·display: none 요소 모두에 checkVisibility() = false 를 돌려준다. happy-dom 에 없어 흉내 낸다.
    for (const id of ['wrap', 'gone']) {
      (document.getElementById(id) as HTMLElement & { checkVisibility: () => boolean }).checkVisibility = () => false;
    }
    const texts = collectBlocks({ scope: 'main', targetLang: 'ko' }).map((b) => b.text);
    expect(texts).toEqual(['Body paragraph one.', 'Body paragraph two.']);
  });
});

describe('header 판별', () => {
  it('글 안 header(제목·요약)는 번역하고, 사이트 머리말·꼬리말·사이드바는 뺀다', () => {
    page(`
      <header><p>Site banner text</p></header>
      <main>
        <article>
          <header><h1>Article title</h1><p>Article summary sentence.</p></header>
          <p>Body text here.</p>
          <aside><p>Related posts</p></aside>
          <footer><p>Tags and share links</p></footer>
        </article>
      </main>`);
    const texts = collectBlocks({ scope: 'main', targetLang: 'ko' }).map((b) => b.text);
    expect(texts).toEqual(['Article title', 'Article summary sentence.', 'Body text here.']);
  });
  it('본문 영역이 없어 body 에서 찾을 때는 사이트 머리말을 뺀다', () => {
    page(`<header><p>Site banner text</p></header><p>Body text here.</p>`);
    expect(collectBlocks({ scope: 'main', targetLang: 'ko' }).map((b) => b.text)).toEqual(['Body text here.']);
  });
});

describe('looksLikeTarget', () => {
  it('한국어·일본어·중국어를 구분한다', () => {
    expect(looksLikeTarget('안녕하세요, 반갑습니다 (hi)', 'ko')).toBe(true);
    expect(looksLikeTarget('Hello world', 'ko')).toBe(false);
    expect(looksLikeTarget('こんにちは世界', 'ja')).toBe(true);
    expect(looksLikeTarget('你好世界', 'ja')).toBe(false);
    expect(looksLikeTarget('你好世界', 'zh')).toBe(true);
    expect(looksLikeTarget('Hello', 'en')).toBe(false);
  });
});
