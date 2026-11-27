import type { PageCommand } from '@/shared/messages';
import { TranslationSession } from '@/content/session';

// manifest 에 등록하지 않는 런타임 주입 스크립트(설계서 §7.3).
// 서비스 워커가 scripting.executeScript 로 넣는다. 네트워크 요청은 하지 않는다.
export default defineContentScript({
  // matches 를 비워 두어 WXT 가 <all_urls> 호스트 권한을 manifest 에 넣지 않게 한다.
  // 주입 가능 범위는 activeTab 권한이 정한다.
  matches: [],
  registration: 'runtime',
  main() {
    const w = window as unknown as { __llmtSession?: TranslationSession };
    if (w.__llmtSession) return;
    const session = new TranslationSession();
    w.__llmtSession = session;
    session.connect();

    browser.runtime.onMessage.addListener((raw: unknown, _sender, sendResponse) => {
      const cmd = raw as PageCommand;
      (async () => {
        switch (cmd.type) {
          case 'page.translate':
            await session.start(cmd.scope);
            break;
          case 'page.restore':
            session.restore();
            break;
          case 'page.setMode':
            session.setMode(cmd.mode);
            break;
          case 'page.toggle':
            session.toggle(cmd.scope);
            break;
          case 'page.translateSelection':
            session.translateSelection();
            break;
          case 'page.explainSelection':
            void session.explainSelection();
            break;
          case 'page.status':
            break;
        }
        sendResponse(session.status());
      })();
      return true;
    });
  },
});
