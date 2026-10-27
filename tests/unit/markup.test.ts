import { describe, expect, it } from 'vitest';
import { protect, restore } from '@/content/markup';
import { tagSignature, isWellFormed } from '@/shared/tags';

function el(html: string): HTMLElement {
  const d = document.createElement('div');
  d.innerHTML = html;
  return d;
}

describe('protect', () => {
  it('인라인 요소를 번호 태그로, 코드·이미지는 자기닫힘 태그로 바꾼다', () => {
    const p = el('See <a href="/x">the <em>docs</em></a> and <code>npm i</code>.');
    const { text, slots } = protect(p);
    expect(text).toBe('See <1>the <2>docs</2></1> and <3/>.');
    expect(slots.map((s) => s.tagName.toLowerCase())).toEqual(['a', 'em', 'code']);
  });

  it('공백을 하나로 접고 < 와 & 를 이스케이프한다', () => {
    const p = el('a   <b>b</b>\n  1 &lt; 2 &amp; 3');
    expect(protect(p).text).toBe('a <1>b</1> 1 &lt; 2 &amp; 3');
  });

  it('텍스트가 없는 요소는 자기닫힘으로 접는다', () => {
    const p = el('x <span class="icon"></span> y <br> z');
    expect(protect(p).text).toBe('x <1/> y <2/> z');
  });
});

describe('restore', () => {
  it('번역문의 태그를 원본 요소로 되돌리고 href 를 보존한다', () => {
    const p = el('See <a href="/x">the <em>docs</em></a> and <code>npm i</code>.');
    const { slots } = protect(p);
    const r = restore('<1><2>문서</2>를</1> 보고 <3/> 하세요.', slots);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const out = document.createElement('div');
    out.appendChild(r.fragment);
    expect(out.innerHTML).toBe('<a href="/x"><em>문서</em>를</a> 보고 <code>npm i</code> 하세요.');
  });

  it('이스케이프를 되돌린다', () => {
    const r = restore('1 &lt; 2 &amp; 3', []);
    expect(r.ok && r.fragment.textContent).toBe('1 < 2 & 3');
  });

  it('태그가 빠지면 실패한다', () => {
    const { slots } = protect(el('a <b>b</b> c'));
    const r = restore('에이 비 씨', slots);
    expect(r.ok).toBe(false);
  });

  it('없는 번호나 짝이 어긋나면 실패한다', () => {
    const { slots } = protect(el('a <b>b</b> <i>c</i>'));
    expect(restore('<1>b</2> <2>c</1>', slots).ok).toBe(false);
    expect(restore('<1>b</1> <9>c</9>', slots).ok).toBe(false);
  });

  it('원자 요소를 여닫이로 돌려줘도 통째 복제로 처리한다', () => {
    const { slots } = protect(el('run <code>ls</code> now'));
    const r = restore('지금 <1>ls</1> 실행', slots);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const out = document.createElement('div');
    out.appendChild(r.fragment);
    expect(out.innerHTML).toBe('지금 <code>ls</code> 실행');
  });
});

describe('tagSignature / isWellFormed', () => {
  it('순서가 달라도 같은 태그 집합이면 서명이 같다', () => {
    expect(tagSignature('<1>a</1> <2/>')).toBe(tagSignature('<2/> <1>b</1>'));
    expect(tagSignature('<1>a</1>')).not.toBe(tagSignature('<1/>'));
  });
  it('중첩이 올바른지 본다', () => {
    expect(isWellFormed('<1>a <2>b</2></1>')).toBe(true);
    expect(isWellFormed('<1>a <2>b</1></2>')).toBe(false);
  });
});
