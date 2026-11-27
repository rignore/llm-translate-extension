import { defineConfig } from 'wxt';
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

// 설계서 §7.3 권한 최소화:
// - 콘텐츠 스크립트는 manifest에 등록하지 않고(activeTab + scripting) 사용자가 팝업을 열 때 주입한다.
// - host_permissions 에는 LLM 제공자 도메인만 넣는다.
// - 「이 사이트 항상 번역」을 켠 사이트에만 optional_host_permissions 로 추가 요청한다(5단계).
//
// `wxt build --mode e2e` 빌드만 <all_urls> 를 host_permissions 에 넣는다(출력: .output/chrome-mv3-e2e).
// Playwright 는 사용자 클릭(activeTab)을 흉내 낼 수 없어서, 자동 테스트에서는 이 권한으로
// 콘텐츠 스크립트를 주입한다. 배포 빌드에는 들어가지 않는다.
export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-svelte'],
  manifest: ({ browser }) => ({
    name: 'LLM Translate',
    description: '내 LLM API 키로 웹 페이지를 원문·번역 병기로 번역합니다.',
    permissions: ['activeTab', 'scripting', 'storage', 'contextMenus'],
    host_permissions: ['https://api.anthropic.com/*'],
    optional_host_permissions: ['<all_urls>'],
    // PDF 뷰어의 pdf.js 4 가 Promise.withResolvers(크롬 119+)를 쓴다.
    minimum_chrome_version: '119',
    commands: {
      'translate-page': {
        suggested_key: { default: 'Alt+A', mac: 'Alt+A' },
        description: '본문 번역 / 원문 보기',
      },
      'translate-full': {
        suggested_key: { default: 'Alt+W', mac: 'Alt+W' },
        description: '전체 페이지 번역 / 원문 보기',
      },
    },
    // 파이어폭스는 확장 ID 가 필요하고, 2025-11 이후 데이터 수집 선언이 필요하다.
    // 이 확장은 사용자가 고른 LLM 제공자에게 번역할 문단 텍스트만 보내고 자체 서버는 없다.
    ...(browser === 'firefox'
      ? {
          browser_specific_settings: {
            gecko: {
              id: 'llm-translate@local.extension',
              strict_min_version: '128.0',
              data_collection_permissions: { required: ['none'] },
            },
          },
        }
      : {}),
  }),
  hooks: {
    // PDF 뷰어용 pdf.js 보조 파일: 글자 대응표(cmaps, 한중일 PDF 의 글자 추출에 필요)와 표준 글꼴.
    'build:publicAssets': (_wxt, files) => {
      for (const dir of ['cmaps', 'standard_fonts']) {
        const src = resolve('node_modules/pdfjs-dist', dir);
        for (const name of readdirSync(src)) {
          files.push({ absoluteSrc: join(src, name), relativeDest: `pdfjs/${dir}/${name}` });
        }
      }
    },
    'build:manifestGenerated': (wxt, manifest) => {
      if (wxt.config.mode === 'e2e') {
        manifest.host_permissions = [...(manifest.host_permissions ?? []), '<all_urls>'];
      }
      if (wxt.config.browser === 'firefox') {
        // WXT 는 파이어폭스를 MV2 로 빌드한다. MV2 에는 optional_host_permissions 가 없어 optional_permissions 로 옮긴다.
        const m = manifest as unknown as Record<string, unknown>;
        delete m.optional_host_permissions;
        delete m.minimum_chrome_version;
        m.optional_permissions = ['<all_urls>'];
      }
    },
  },
});
