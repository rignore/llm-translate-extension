// 커스텀 base URL 의 호스트 권한(설계서 §7.3). 사용자 클릭 안에서만 요청할 수 있으므로 옵션 페이지가 부른다.
import { originPattern } from './presets';

export interface PermissionResult {
  pattern: string | null;
  granted: boolean;
}

export async function hasHostPermission(baseUrl: string): Promise<PermissionResult> {
  const pattern = originPattern(baseUrl);
  if (!pattern) return { pattern: null, granted: false };
  const granted = await browser.permissions.contains({ origins: [pattern] });
  return { pattern, granted };
}

/** 이미 있으면 묻지 않고, 없으면 크롬 권한 창을 띄운다. 거절하면 granted=false. */
export async function ensureHostPermission(baseUrl: string): Promise<PermissionResult> {
  const current = await hasHostPermission(baseUrl);
  if (!current.pattern || current.granted) return current;
  try {
    const granted = await browser.permissions.request({ origins: [current.pattern] });
    return { pattern: current.pattern, granted };
  } catch {
    return { pattern: current.pattern, granted: false };
  }
}
