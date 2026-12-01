# llm-translate-extension

사용자 본인의 LLM API 키로 웹 페이지를 원문·번역문 병기로 번역하는 크롬(Manifest V3) 확장 프로그램.

- 설계 문서: [docs/design.md](docs/design.md)
- 진행 상태(2026-11-25): **설계서 1~8단계 구현 완료**. 병기 번역, 캐시, 스타일, 제공자 여러 개(Anthropic·OpenAI 호환), 사이트 규칙·호버·선택·단축키·우클릭, 사용량 추정, 설정 백업, 다크 모드, 파이어폭스 빌드, 구독 CLI 로컬 브리지, PDF 번역 뷰어, 드래그한 글의 문맥 설명까지 들어갔다. 다음은 실사용 피드백 반영과 2차 범위(자막·입력창 번역) 검토.

## 개발

```bash
npm install
npm run dev          # 확장을 로드한 Chrome 을 띄워 개발(HMR)
npm run build        # 배포 빌드 → .output/chrome-mv3
npm run build:firefox   # 파이어폭스 빌드 → .output/firefox-mv2 (MV2, about:debugging 에서 임시 로드)
npm run check        # svelte-check 타입 검사
npm test             # vitest 단위 테스트(태그 보호·스캐너·검증기·PDF 문단 복원 등)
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
│   ├── pdf/                # PDF 번역 뷰어 페이지(pdf.html)
│   └── options/            # 옵션 페이지(Svelte)
├── background/
│   ├── providers/          # 제공자 어댑터(Anthropic SDK, OpenAI 호환 fetch: JSON 모드 자동 하향)
│   ├── scheduler.ts        # 탭별 큐·배치·동시성·초당 한도·재시도·취소·캐시 조회
│   ├── site-scripts.ts     # 「항상 번역」 사이트의 콘텐츠 스크립트 동적 등록
│   ├── explain.ts          # 선택 영역 설명: 프롬프트·답 칸 나누기·세션 캐시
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
│   ├── context.ts          # 선택 영역 설명에 붙일 문맥(문단·다른 언어판·절 제목) 수집
│   └── ui.ts               # 떠 있는 진행 표시·선택 번역/설명 버튼과 카드(Shadow DOM)
├── pdf/
│   ├── layout.ts           # PDF 글자 조각을 문단으로 복원(2단·하이픈·제목·수식 거르기)
│   └── viewer.ts           # 페이지 렌더링·지연 번역·나란히 보기·원문 위치 강조
└── shared/                 # 설정 스키마·메시지 규약·태그 규약·기본 프롬프트·제공자 프리셋·호스트 권한·사이트 규칙
tools/bridge/server.mjs     # Claude Code·Codex 구독 CLI 를 OpenAI 호환 API 로 감싸는 로컬 브리지
tests/unit/                 # vitest
tests/e2e/                  # Playwright 검증 스크립트·모의 API 서버·샘플 페이지
```

설계 원칙 요약: API 키는 서비스 워커만 읽는다. 콘텐츠 스크립트는 네트워크를 쓰지 않는다. manifest 의 호스트 권한은 api.anthropic.com 뿐이고, 다른 제공자 주소는 옵션 페이지에서 「주소 저장·권한 요청」을 누를 때 그 도메인만 추가로 묻는다. 페이지 접근은 `activeTab` 으로 받는다. `--mode e2e` 빌드만 자동 테스트용으로 `<all_urls>` 를 추가한다.

## 구독으로 번역하기 (로컬 브리지, 선택)

API 키 대신 Claude Code(Claude 구독)나 Codex(ChatGPT 구독)로 번역할 수 있다. 확장이 CLI 를 직접 부를 수는 없으므로, PC 에서 작은 중계 서버를 띄운다.

```bash
npm run bridge                                  # http://127.0.0.1:8787/v1 에서 대기
node tools/bridge/server.mjs --codex-model gpt-5.x-codex --concurrency 1   # 옵션 지정 예
```

터미널을 매번 열기 귀찮으면 macOS 로그인 때 자동으로 띄운다(launchd 사용자 에이전트). 꺼져도 10초 안에 다시 뜬다.

```bash
npm run bridge:autostart       # 등록하고 바로 시작(이후 로그인할 때마다 자동 실행)
npm run bridge:status          # 등록 여부와 응답 확인
npm run bridge:autostart:off   # 멈추고 등록 해제
tools/bridge/autostart-mac.sh restart   # 브리지 코드를 고친 뒤 다시 시작
```

브리지는 요청마다 한 줄씩 로그를 남긴다(모델, 글자 수, 대기·처리 시간, 결과, 동시 실행 수. 번역할 글 내용은 남기지 않는다). 번역이 멈춘 것 같으면 `tail -f ~/Library/Logs/llm-translate-bridge.log` 로 어느 요청이 오래 걸리거나 실패했는지 본다.

등록할 때 지금 셸에서 찾은 `node`·`claude`·`codex` 의 절대 경로와 PATH 를 설정 파일(`~/Library/LaunchAgents/com.llm-translate.bridge.plist`)에 적는다. Node 나 CLI 를 다른 위치로 다시 설치했거나 저장소 폴더를 옮겼으면 `npm run bridge:autostart` 를 한 번 더 실행한다. 로그는 `~/Library/Logs/llm-translate-bridge.log` 에 쌓인다.

1. 터미널에서 `claude login` 또는 `codex login` 이 되어 있어야 한다.
2. 브리지를 띄운 채 확장 옵션에서 「제공자 추가」로 **Claude Code (로컬 브리지)** 또는 **Codex (로컬 브리지)** 를 고르고 「주소 저장·권한 요청」으로 127.0.0.1 접근을 허용한다. 키는 비워 둔다.
3. 「연결 테스트」가 성공하면 그 제공자를 「번역에 사용」으로 지정한다.

| 항목 | 내용 |
|---|---|
| 모델 지정 | `claude-code:haiku` 처럼 콜론 뒤에 별칭을 붙인다. Codex 는 ChatGPT 계정이 허용하는 모델만 된다. `codex` 대화형에서 `/model` 로 목록을 확인하고 `codex:<모델명>` 또는 `--codex-model` 로 지정한다 |
| 속도 | CLI 를 매 배치마다 새로 띄우므로 배치 하나에 5초 안팎이 걸린다. 그래서 브리지와 확장 모두 6개를 동시에 처리한다(실측 9,000자 18.1초 → 6.1초). 브리지 쪽은 `--concurrency`, 확장 쪽은 제공자 편집의 「동시 요청 수」로 바꾼다. 옵션 「페이지 전체를 바로 번역」(기본 켜짐)으로 화면 밖 문단까지 처음부터 함께 보내고, 페이지를 동시 처리 칸 수만큼 고르게 나눠 한 차례에 끝낸다(실측 18,000자 23.3초 → 13.7초) |
| 격리 | Claude Code 는 도구·MCP·세션 저장·사용자 설정을 끄고 빈 임시 폴더에서 실행해 CLAUDE.md 가 번역에 끼어들지 않게 한다. Codex 는 읽기 전용 샌드박스·임시 세션으로 돌린다 |
| 보안 | 127.0.0.1 에만 바인딩하고 인증은 없다. 같은 PC 의 다른 프로그램도 부를 수 있으므로 공용 PC 에서는 쓰지 않는다 |
| 주의 | 구독의 사용량 한도를 번역이 잠식한다. 구독을 다른 프로그램의 백엔드로 쓰는 것이 약관상 허용되는지는 확인된 바 없으므로 개인 사용에 한정한다 |

브리지 자체는 `tests/unit/bridge.test.ts` 와 `tests/e2e/phase7.mjs` 가 가짜 CLI 로 검증한다. 실제 CLI 와의 연동은 로그인된 환경에서 직접 확인해야 한다.

## 드래그한 글 설명

웹 페이지나 PDF 뷰어에서 글을 드래그하면 「설명」 버튼이 뜬다(웹 페이지는 「번역」 버튼과 나란히, 우클릭 메뉴 「선택 영역 설명」도 같다). 누르면 카드에 「뜻」, 「이 글에서」, 「예시」 3칸으로 풀이가 나온다. 선택한 글만이 아니라 그 글이 든 문단·같은 문단의 원문(또는 번역문)·가까운 절 제목을 함께 보내 문맥에 맞는 뜻을 받는다. 번역에 쓰는 제공자를 그대로 쓰고, 같은 선택은 브라우저를 닫기 전까지 다시 요청하지 않는다.

## PDF 번역

크롬의 PDF 화면에는 확장이 들어갈 수 없어서, PDF 는 확장의 번역 뷰어로 다시 연다.

1. PDF 탭에서 툴바 아이콘을 누르고 「PDF 번역 뷰어로 열기」를 누른다(단축키 `Alt+A`·우클릭 메뉴도 같다). 처음 한 번은 그 사이트에서 PDF 를 내려받을 권한을 묻는다.
2. 왼쪽에 원문 페이지, 오른쪽에 문단별 번역이 나온다. 화면에 가까운 쪽부터 번역한다. 번역 문단에 마우스를 올리면 원문 위치가 표시된다.
3. 내 컴퓨터의 PDF 는 뷰어 상단 「PDF 파일 열기」로 고르거나 창에 끌어다 놓는다.

스캔한 이미지 PDF(글자 정보 없음)는 번역할 수 없다. 표는 줄 단위로 번역돼 표 모양이 남지 않는다. 문단 복원 규칙은 `tests/unit/pdf-fixture.test.ts` 가 2단 논문 픽스처(`tests/e2e/fixtures/paper.pdf`, `node tests/e2e/make-pdf-fixture.mjs` 로 다시 생성)로 검증한다.

## 파이어폭스

`npm run build:firefox` 는 MV2 로 빌드한다(WXT 기본). manifest 에 확장 ID 와 데이터 수집 선언(`none`)을 넣었고, 선택 호스트 권한은 `optional_permissions` 로 옮겼다. 자동 테스트는 크롬(Chromium)에서만 돌렸으므로 파이어폭스에서는 `about:debugging` 으로 임시 로드해 옵션 저장·번역·권한 요청을 직접 확인해야 한다.

## 라이선스

[MIT](LICENSE). 빌드 결과물에 함께 들어가는 pdf.js 는 Apache-2.0 을 따른다. pdf.js 의 표준 글꼴은 각 글꼴의 라이선스 파일(`LICENSE_FOXIT`, `LICENSE_LIBERATION`)을 따르며, 빌드할 때 글꼴과 함께 복사된다.
