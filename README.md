# llm-translate-extension

사용자 본인의 LLM API 키로 웹 페이지를 원문·번역문 병기로 번역하는 크롬(Manifest V3) 확장 프로그램.

- 설계 문서: [docs/design.md](docs/design.md)
- 진행 상태(2026-10-27): **설계서 1~6단계 구현 완료(v0.1)**. 병기 번역, 캐시, 스타일, 제공자 여러 개(Anthropic·OpenAI 호환), 사이트 규칙·호버·선택·단축키·우클릭, 사용량 추정, 설정 백업, 다크 모드, 파이어폭스 빌드까지 들어갔다. 다음은 실사용 피드백 반영과 2차 범위(PDF·자막·입력창 번역) 검토.

## 개발

```bash
npm install
npm run dev          # 확장을 로드한 Chrome 을 띄워 개발(HMR)
npm run build        # 배포 빌드 → .output/chrome-mv3
npm run build:firefox   # 파이어폭스 빌드 → .output/firefox-mv2 (MV2, about:debugging 에서 임시 로드)
npm run check        # svelte-check 타입 검사
npm test             # vitest 단위 테스트(태그 보호·스캐너·검증기·프롬프트)
npm run build:e2e && npm run test:e2e   # Playwright 자동 검증(모의 Anthropic 서버로 번역 흐름 전체)
```

수동 설치: `npm run build` 뒤 Chrome 의 `chrome://extensions` 에서 「개발자 모드」를 켜고 「압축해제된 확장 프로그램을 로드」로 `.output/chrome-mv3` 폴더를 선택한다. 툴바 아이콘의 「옵션 열기」에서 API 키를 넣고 「연결 테스트」를 누른다.

## 구조

```
src/
├── entrypoints/
│   ├── background.ts       # 서비스 워커: 유일한 LLM 호출 지점, 1회성 요청 처리, 콘텐츠 포트
│   ├── content.ts          # 런타임 주입 콘텐츠 스크립트(manifest 미등록, activeTab 으로 주입)
│   ├── popup/              # 툴바 팝업(Svelte)
│   └── options/            # 옵션 페이지(Svelte)
├── background/
│   ├── providers/          # 제공자 어댑터(Anthropic SDK, OpenAI 호환 fetch: JSON 모드 자동 하향)
│   ├── scheduler.ts        # 탭별 큐·배치·동시성·초당 한도·재시도·취소·캐시 조회
│   ├── site-scripts.ts     # 「항상 번역」 사이트의 콘텐츠 스크립트 동적 등록
│   ├── usage.ts            # 달·제공자·모델별 토큰 사용량과 비용 추정(단가표)
│   └── transfer.ts         # 설정 내보내기/가져오기(키 제외 기본)
│   ├── cache.ts            # 번역 캐시(SHA-256 키, storage.local/session, 50 MB LRU)
│   ├── prompt.ts           # 시스템 프롬프트 조립·구조화 출력 스키마
│   ├── validator.ts        # 응답 id·번호 태그 검증
├── content/
│   ├── scanner.ts          # 번역 대상 블록 수집(제외 규칙·본문 판별·혼합 노드 감싸기)
│   ├── markup.ts           # 인라인 마크업을 번호 태그로 치환·복원
│   ├── renderer.ts         # 병기 삽입·번역문만·실패 표시·원문 복구
│   ├── session.ts          # 페이지 번역 상태·지연 번역·동적 콘텐츠·keepalive·호버·선택·규칙
│   └── ui.ts               # 떠 있는 진행 표시·선택 번역 버튼과 카드(Shadow DOM)
└── shared/                 # 설정 스키마·메시지 규약·태그 규약·기본 프롬프트·제공자 프리셋·호스트 권한·사이트 규칙
tests/unit/                 # vitest
tests/e2e/                  # Playwright 검증 스크립트·모의 API 서버·샘플 페이지
```

설계 원칙 요약: API 키는 서비스 워커만 읽는다. 콘텐츠 스크립트는 네트워크를 쓰지 않는다. manifest 의 호스트 권한은 api.anthropic.com 뿐이고, 다른 제공자 주소는 옵션 페이지에서 「주소 저장·권한 요청」을 누를 때 그 도메인만 추가로 묻는다. 페이지 접근은 `activeTab` 으로 받는다. `--mode e2e` 빌드만 자동 테스트용으로 `<all_urls>` 를 추가한다.

## 파이어폭스

`npm run build:firefox` 는 MV2 로 빌드한다(WXT 기본). manifest 에 확장 ID 와 데이터 수집 선언(`none`)을 넣었고, 선택 호스트 권한은 `optional_permissions` 로 옮겼다. 자동 테스트는 크롬(Chromium)에서만 돌렸으므로 파이어폭스에서는 `about:debugging` 으로 임시 로드해 옵션 저장·번역·권한 요청을 직접 확인해야 한다.
