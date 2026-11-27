// 선택 영역 설명: 드래그한 글이 무슨 뜻인지 문맥에 맞춰 짧게 풀어 준다.
// 콘텐츠 스크립트·PDF 뷰어가 문맥을 모아 서비스 워커에 보내고, 서비스 워커가 LLM 을 부른다.

export interface ExplainContext {
  pageTitle: string;
  /** 선택한 글에 가장 가까운 앞쪽 제목(절 제목) */
  section?: string;
  /** 선택한 글이 들어 있는 문단 */
  paragraph?: string;
  /** 같은 문단의 다른 언어판. 번역문을 골랐으면 원문, 원문을 골랐으면 번역문. */
  counterpart?: string;
}

export interface Explanation {
  /** 일반적인 뜻 */
  meaning: string;
  /** 이 글 안에서의 의미 */
  inContext: string;
  /** 필요할 때만 */
  example?: string;
  cached: boolean;
}

/** 문맥이 너무 길면 요청이 느려지고 비용이 늘어 자른다. */
export const MAX_CONTEXT_CHARS = 2000;
export const MAX_SELECTION_CHARS = 1000;

/** 화면에 보일 글자만 남기고 공백을 정리한다. */
export function clip(text: string | undefined | null, max: number): string | undefined {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return undefined;
  return t.length > max ? `${t.slice(0, max)}…` : t;
}
