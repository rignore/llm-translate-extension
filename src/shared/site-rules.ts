// 사이트 규칙(설계서 §5.1). URL 패턴별로 자동 번역·번역 안 함·포함/제외 선택자를 정한다.

export type SiteRuleMode = 'always' | 'never' | 'ask';

export interface SiteRule {
  /** URL 글롭 패턴. 예: https://news.ycombinator.com/*  또는  *://*.wikipedia.org/wiki/* */
  match: string;
  mode: SiteRuleMode;
  /** 비우면 본문 자동 판별. 채우면 이 선택자에 맞는 요소 안만 번역한다. */
  include?: string[];
  /** 이 선택자에 맞는 요소(와 그 안)는 번역하지 않는다. */
  exclude?: string[];
}

export function globToRegExp(glob: string): RegExp {
  const escaped = glob
    .trim()
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'i');
}

export function ruleMatches(rule: SiteRule, url: string): boolean {
  try {
    return globToRegExp(rule.match).test(url);
  } catch {
    return false;
  }
}

/** 목록에서 먼저 맞는 규칙 하나. */
export function findRule(rules: SiteRule[], url: string): SiteRule | undefined {
  return rules.find((r) => ruleMatches(r, url));
}

/** 팝업의 「이 사이트 항상 번역」이 만드는 기본 패턴. 예: https://example.com/* */
export function sitePatternFor(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return `${u.protocol}//${u.host}/*`;
  } catch {
    return null;
  }
}

/** 규칙 글롭을 크롬 match pattern 으로. 글롭이 match pattern 문법에 맞지 않으면 null. */
export function toMatchPattern(glob: string): string | null {
  const m = glob.trim().match(/^(\*|https?):\/\/([^/]+)(\/.*)?$/);
  if (!m) return null;
  const [, scheme, host, path] = m;
  if (!/^(\*|(\*\.)?[a-z0-9.-]+)(:\d+)?$/i.test(host!)) return null;
  return `${scheme}://${host}${path && path !== '' ? path : '/*'}`;
}

export function parseSelectorList(text: string): string[] {
  return text
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}
