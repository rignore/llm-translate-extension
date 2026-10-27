// 「항상 번역」 사이트에 콘텐츠 스크립트를 자동 주입하기 위한 동적 등록(설계서 §5.1·§7.3).
// 호스트 권한이 있는 패턴만 등록한다. 권한은 옵션·팝업에서 사용자 클릭으로 받는다.
import { loadSettings } from '@/shared/settings';
import { toMatchPattern } from '@/shared/site-rules';

const SCRIPT_ID = 'llmt-auto';

let chain: Promise<unknown> = Promise.resolve();

/** 설정 변경 이벤트와 명시 호출이 겹쳐도 등록이 꼬이지 않게 직렬로 실행한다. */
export function syncSiteScripts(): Promise<{ registered: string[] }> {
  const next = chain.then(syncOnce, syncOnce);
  chain = next.catch(() => undefined);
  return next;
}

async function syncOnce(): Promise<{ registered: string[] }> {
  const settings = await loadSettings();
  const patterns: string[] = [];
  for (const rule of settings.siteRules.filter((r) => r.mode === 'always')) {
    const mp = toMatchPattern(rule.match);
    if (!mp) continue;
    try {
      if (await browser.permissions.contains({ origins: [mp] })) patterns.push(mp);
    } catch {
      // 잘못된 패턴은 건너뛴다
    }
  }
  const existing = await browser.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] });
  if (patterns.length === 0) {
    if (existing.length > 0) await browser.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
    return { registered: [] };
  }
  const script: Browser.scripting.RegisteredContentScript = {
    id: SCRIPT_ID,
    js: ['/content-scripts/content.js'],
    matches: patterns,
    runAt: 'document_idle',
  };
  if (existing.length > 0) await browser.scripting.updateContentScripts([script]);
  else await browser.scripting.registerContentScripts([script]);
  return { registered: patterns };
}
