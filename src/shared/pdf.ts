// PDF 감지와 번역 뷰어 주소. 크롬·파이어폭스의 내장 PDF 뷰어에는 콘텐츠 스크립트를 넣을 수 없어서,
// PDF 탭은 확장 안의 번역 뷰어(pdf.html)로 다시 연다.

export const VIEWER_PAGE = '/pdf.html';

/** 주소만 보고 PDF 일 가능성이 높은지 판단한다. 내용 형식(content type)을 못 읽을 때의 대비책이다. */
export function looksLikePdfUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (!/^(https?|file):$/.test(u.protocol)) return false;
  if (/\.pdf$/i.test(u.pathname)) return true;
  // 확장자 없이 PDF 를 주는 대표 사이트(arXiv·OpenReview)
  if (/(^|\.)arxiv\.org$/.test(u.hostname) && /^\/pdf\//.test(u.pathname)) return true;
  if (/(^|\.)openreview\.net$/.test(u.hostname) && u.pathname === '/pdf') return true;
  return false;
}

export function viewerUrl(fileUrl: string): string {
  return `${browser.runtime.getURL(VIEWER_PAGE)}?file=${encodeURIComponent(fileUrl)}`;
}

export function isViewerUrl(url: string): boolean {
  return url.startsWith(browser.runtime.getURL(VIEWER_PAGE));
}

/** 뷰어가 PDF 를 내려받으려면 이 출처의 접근 권한이 필요하다(교차 출처 요청). http(s) 가 아니면 null. */
export function originPatternOf(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return `${u.protocol}//${u.hostname}/*`;
  } catch {
    return null;
  }
}
