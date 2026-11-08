# LLM 번역 크롬 확장 프로그램 설계서

작성일: 2026-10-27 · 상태: v0.1 · 구현 진행: 1~6단계 전부 완료 2026-10-27(v0.1). 파이어폭스는 빌드만 확인, 실기기 검증 전

이 문서는 Immersive Translate(몰입형 번역)와 같은 방식으로 웹 페이지를 원문·번역문 병기(bilingual)로 번역하되, 번역 엔진을 사용자가 직접 입력한 LLM API 키로 호출하는 크롬 확장 프로그램의 설계를 담는다. 독자는 이 확장을 구현할 개발자와 범위를 결정할 PM이다.

---

## 1. 벤치마크: Immersive Translate가 무엇인가

Immersive Translate는 2023년 출시된 브라우저 번역 확장이다. 핵심 차별점은 페이지 원문을 번역문으로 덮어쓰지 않고, 문단마다 원문 바로 아래에 번역문을 끼워 넣는 병기 방식이다. 사용자는 원문과 번역을 같은 자리에서 대조할 수 있다.

### 1.1 기능 목록

| 영역 | 기능 | 비고 |
|---|---|---|
| 웹 페이지 | 본문 영역만 번역(Alt+A), 전체 페이지 번역(Alt+W), 우클릭 메뉴, 툴바 아이콘, 페이지 우측 떠 있는 버튼 | 본문 영역 판별 알고리즘은 비공개 |
| 표시 모드 | 병기(기본), 번역문만 보기, 번역문 스타일(밑줄·배경색·흐림 등) 사용자 지정 | |
| 마우스 호버 | Shift를 누른 채 문단에 마우스를 올리면 그 문단만 번역 | 기본은 꺼져 있음 |
| 입력창 번역 | 아무 텍스트 입력창에서 작성한 글을 외국어로 번역 | |
| PDF·전자책 | 온라인·로컬 PDF 병기 번역, EPUB·Mobi 병기 읽기·내보내기 | |
| 영상 자막 | YouTube·Netflix·Coursera 등 병기 자막, Zoom·Meet·Teams 회의 자막, srt·ass 자막 파일 번역 | |
| 이미지·만화 | 이미지 OCR 번역(무료판은 브라우저 내 OCR, Pro는 서버 OCR), 만화 번역(Pro) | |
| 번역 엔진 | Google·DeepL·OpenAI(ChatGPT)·Gemini·Claude(프록시 경유)·Ollama 등 선택, 사용자 API 키 입력, 키 여러 개를 쉼표로 넣으면 번갈아 사용(load balancing) | |
| 프롬프트 설정 | 시스템 프롬프트·단일 문단 프롬프트·다중 문단 프롬프트·자막 프롬프트를 사용자 편집, 플레이스홀더 `{{text}}` `{{to}}` `{{from}}` `{{title_prompt}}` 등 | |
| 요청 제어 | 초당 최대 요청 수(기본 10, 권장 5) | 429 오류 회피 목적 |

### 1.2 LLM 엔진 동작 방식(공개 문서 기준)

- **다중 문단 묶음 전송**: 문단 여러 개를 한 요청에 담는다. 구분자 방식은 문단 사이를 `%%`로 나누고, 모델에게 같은 개수·같은 형식으로 돌려 달라고 지시한다. YAML 방식은 `- id: 1\n  text: …` 목록을 보내고, 모델이 `text` 필드에 번역을 써서 같은 구조로 돌려준다.
- **기본 시스템 프롬프트 요지**: "당신은 {{to}} 원어민 전문 번역가다. 번역문만 출력하고 설명을 붙이지 말라. 문단 수와 형식을 유지하라. HTML 태그 위치를 보존하라. 고유명사·코드는 번역하지 말라."
- **문맥 주입**: 페이지 제목(`{{imt_title}}`), 요약·용어집(Pro)을 "## Context Awareness" 블록으로 프롬프트에 끼운다.
- **리치 텍스트 모드**: 문단 안의 링크·강조 같은 인라인 HTML을 유지하려고 HTML 자체를 모델에 보내는 옵션이 있다.

### 1.3 이번 설계가 가져올 것과 버릴 것

| 가져온다 | 이유 |
|---|---|
| 문단 단위 병기 표시, 번역문만 보기 토글 | 제품의 핵심 가치. 대조 읽기가 가능해야 LLM 번역의 오역을 사용자가 잡는다 |
| 문단 묶음 전송 + 구조화된 응답 | 요청 수를 줄여야 비용·속도·429 오류가 함께 좋아진다 |
| 사용자 편집 가능한 프롬프트 + 플레이스홀더 | 도메인별 용어·말투를 사용자가 조정해야 번역 품질이 올라간다 |
| 호버 번역, 선택 영역 번역 | 전체 번역보다 토큰을 적게 쓰는 사용 패턴이라 비용 통제에 유리하다 |
| 사이트별 규칙(항상 번역·번역 안 함·제외 선택자) | 자주 가는 사이트에서 매번 버튼을 누르지 않게 한다 |
| 초당 요청 수 제한, 키 여러 개 번갈아 쓰기 | 개인 API 키의 분당 한도(rate limit)를 넘기지 않으려면 필요하다 |

| 버린다(1차 범위 밖) | 이유 |
|---|---|
| PDF·EPUB·자막·이미지·만화 번역 | 각각 별도 렌더러(pdf.js, 자막 DOM 훅, OCR)가 필요해 공수가 웹 페이지 번역과 맞먹는다. 2차 이후로 미룬다 |
| 자체 서버·구독·Pro 기능 | 이 확장은 사용자 키 직접 호출(BYOK, Bring Your Own Key) 구조라 서버가 없다 |

---

## 2. 제품 범위와 가정

### 2.1 목표 사용자와 과업

- 사용자: 영어·일본어 등 외국어 웹 문서를 매일 읽는 개인. 자기 LLM API 키를 가지고 있다.
- 과업 1: 외국어 페이지를 열고 한 번의 조작으로 본문을 한국어 병기로 읽는다.
- 과업 2: 특정 문단만 빠르게 확인한다(호버·선택).
- 과업 3: 자주 가는 사이트는 열자마자 자동으로 번역된다.

### 2.2 가정

⚠️ 가정 1: 1차 범위는 **웹 페이지 본문 번역**이다. PDF·자막·이미지는 제외한다.
근거: 사용자 요청이 "Immersive Translate 같은 것"이고, 그 제품의 사용 빈도 1위 기능이 웹 페이지 병기 번역이다.
확인 필요: PDF나 YouTube 자막이 1차에 꼭 필요하면 알려 달라. 구조상 추가는 가능하다(§9).

⚠️ 가정 2: 지원 LLM은 **Anthropic Messages API**와 **OpenAI 호환 Chat Completions API** 두 종류다. 이 둘이면 Claude·OpenAI·Gemini(OpenAI 호환 엔드포인트)·DeepSeek·OpenRouter·Ollama·LM Studio를 모두 덮는다.
근거: 오픈소스 유사 확장(Margin Read, OpenRead, Duo Translator)이 전부 이 두 어댑터로 수렴했다.

⚠️ 가정 3: 배포 대상은 크롬 웹스토어가 아니라 **개인·팀 내부 사용(개발자 모드 로드 또는 비공개 배포)**이다.
근거: 요청에 스토어 심사 언급이 없다. 스토어 배포라면 `<all_urls>` 권한 정당화와 개인정보 처리 방침이 추가로 필요하다(§7.3).

---

## 3. 핵심 기술 제약(크롬 Manifest V3)

설계 전체를 지배하는 제약 4가지를 먼저 적는다. 이 제약 때문에 아키텍처(§4)가 아래와 같이 갈린다.

| 제약 | 내용 | 설계에 미치는 영향 |
|---|---|---|
| CORS | 콘텐츠 스크립트(페이지 안에서 도는 코드)는 네트워크 요청에서 페이지의 출처(origin)를 따른다. 따라서 콘텐츠 스크립트가 직접 `api.anthropic.com`을 부르면 CORS에 막힌다. 확장의 서비스 워커(백그라운드)는 `host_permissions`에 적힌 도메인이면 호출할 수 있다 | LLM 호출은 전부 서비스 워커가 한다. 콘텐츠 스크립트는 메시지로 요청·수신만 한다 |
| 서비스 워커 수명 | 서비스 워커는 30초 동안 이벤트가 없으면 종료된다. 하나의 이벤트 처리가 5분을 넘어도 종료된다. `fetch` 응답이 30초 안에 도착하지 않아도 종료된다. 크롬 114부터 메시지를 보내면 타이머가 초기화된다 | 요청 하나를 30초 안에 첫 바이트가 오도록 작게 유지한다. 번역 중에는 콘텐츠 스크립트가 20초마다 keepalive 메시지를 보낸다. 큐·진행 상태는 메모리 변수가 아니라 `chrome.storage.session`에 둔다 |
| API 키 보관 | 확장 저장소(`chrome.storage.local`)는 같은 브라우저 프로필의 다른 확장은 못 읽지만, 사용자 PC에 접근 가능한 사람은 읽을 수 있다. 콘텐츠 스크립트에 키를 넘기면 페이지의 다른 스크립트가 가로챌 가능성이 생긴다 | 키는 서비스 워커만 읽는다. 콘텐츠 스크립트·팝업으로 키 값을 절대 보내지 않는다. 동기화 저장소(`storage.sync`)에는 기본적으로 넣지 않는다 |
| 권한 범위 | 모든 사이트에 콘텐츠 스크립트를 상시 주입하려면 `<all_urls>` 호스트 권한이 필요하다. 반면 `activeTab` 권한은 사용자가 아이콘을 누른 탭에만 임시로 접근한다 | 기본은 `activeTab` + `scripting`으로 클릭 시 주입한다. "이 사이트는 항상 번역" 규칙을 켠 사이트에만 `optional_host_permissions`로 권한을 추가 요청한다 |

---

## 4. 아키텍처

### 4.1 구성 요소

```
확장 프로그램
├── 서비스 워커 (background)          ― 유일한 LLM 호출 지점
│   ├── 요청 큐·동시 실행 제어 (Scheduler)
│   ├── 제공자 어댑터 (Anthropic / OpenAI 호환)
│   ├── 프롬프트 조립기 (템플릿 + 플레이스홀더)
│   ├── 응답 검증기 (id 일치·개수 일치·태그 보존)
│   ├── 번역 캐시 (storage.local, 해시 키)
│   └── 설정 저장소 접근 (API 키는 여기서만 읽음)
├── 콘텐츠 스크립트 (페이지 안)        ― DOM만 다룸, 네트워크 없음
│   ├── 블록 스캐너 (번역 대상 문단 수집)
│   ├── 인라인 마크업 보호기 (태그를 번호 placeholder로 치환·복원)
│   ├── 렌더러 (병기 삽입·번역문만·원문 복구)
│   ├── 관찰자 (IntersectionObserver 지연 번역, MutationObserver 동적 콘텐츠)
│   └── 페이지 UI (떠 있는 버튼·진행 표시, Shadow DOM으로 격리)
├── 팝업 (툴바 아이콘)                  ― 번역 켜기/끄기, 표시 모드, 제공자·모델 선택, 진행률
└── 옵션 페이지                          ― 제공자·키·모델·언어·프롬프트·사이트 규칙·캐시 관리
```

### 4.2 번역 1회의 흐름(전체 페이지 번역)

1. 사용자가 팝업의 「번역」을 누르거나 단축키(Alt+A)를 누른다.
2. 서비스 워커가 `scripting.executeScript`로 현재 탭에 콘텐츠 스크립트를 주입한다(이미 있으면 생략).
3. 콘텐츠 스크립트의 블록 스캐너가 번역 대상 문단을 수집해 각 문단에 고유 id를 붙인다. 인라인 마크업 보호기가 문단 안의 `<a>`·`<strong>`·`<code>` 등을 번호 placeholder로 바꾼다.
4. 콘텐츠 스크립트는 **화면에 보이는 문단부터** 서비스 워커에 보낸다. 보이지 않는 문단은 IntersectionObserver가 화면에 가까워질 때 보낸다.
5. 서비스 워커의 Scheduler가 문단을 묶어(배치) 큐에 넣고, 캐시에 있는 문단은 즉시 돌려준다. 나머지는 동시 실행 한도 안에서 제공자 어댑터로 보낸다.
6. 응답이 오면 검증기가 id와 개수를 대조한다. 어긋난 문단은 1개씩 재요청한다.
7. 콘텐츠 스크립트의 렌더러가 placeholder를 원래 태그로 복원해 원문 아래에 삽입한다. 진행률을 떠 있는 버튼에 표시한다.
8. 번역 중 콘텐츠 스크립트는 20초마다 서비스 워커에 keepalive 메시지를 보낸다. 모든 배치가 끝나면 멈춘다.

### 4.3 메시지 규약(콘텐츠 스크립트와 서비스 워커 사이)

| 메시지 | 방향 | 내용 |
|---|---|---|
| `translate.request` | 콘텐츠 스크립트가 워커에 보냄 | `{ tabId, pageUrl, pageTitle, targetLang, blocks: [{id, text, html?}] }` |
| `translate.result` | 워커가 콘텐츠 스크립트에 보냄 | `{ results: [{id, text}], failed: [id] }` 배치 단위로 여러 번 |
| `translate.progress` | 워커가 콘텐츠 스크립트·팝업에 보냄 | `{ done, total, inFlight, cachedHits }` |
| `translate.cancel` | 콘텐츠 스크립트·팝업이 워커에 보냄 | 해당 탭의 큐를 비운다 |
| `keepalive` | 콘텐츠 스크립트가 워커에 보냄 | 본문 없음, 20초 간격 |

통신은 `chrome.runtime.connect`로 연 포트(장기 연결)를 쓴다. 탭이 닫히면 포트가 끊기고 워커가 그 탭의 큐를 정리한다.

---

## 5. 세부 설계

### 5.1 블록 스캐너(번역 대상 수집)

**포함**: `p`, `h1`~`h6`, `li`, `blockquote`, `td`/`th`, `dd`/`dt`, `figcaption`, 그리고 블록 자식 없이 텍스트만 가진 `div`/`span`/`section`(기사 본문이 div로만 된 사이트 대응).

**제외**: `script`·`style`·`noscript`·`code`·`pre`·`kbd`·`textarea`·`input`·`button`·`select`, `nav`·`header`·`footer`·`aside` 안의 짧은 텍스트, `contenteditable`, `aria-hidden="true"`, 화면에 없는 요소(`display:none`, 크기 0), 이미 번역된 블록(우리 확장이 붙인 `data-llmt-id` 보유), 글자 수가 2자 이하이거나 숫자·기호만 있는 블록, 대상 언어와 같은 언어로 판별된 블록(간단한 문자 집합 휴리스틱, 한글 비율 70% 이상이면 건너뜀).

**본문 영역 우선**: `article`, `main`, `[role=main]`이 있으면 그 안을 먼저, 없으면 Readability 계열 휴리스틱(텍스트 밀도가 높은 최대 컨테이너)을 쓴다. "전체 페이지 번역"은 이 필터를 끈다.

**사이트 규칙**(옵션 페이지에서 편집, JSON):
```json
{
  "match": "https://news.ycombinator.com/*",
  "mode": "always" | "never" | "ask",
  "include": [".comment", ".titleline"],
  "exclude": [".reply", "code"]
}
```

**동적 콘텐츠**: MutationObserver로 새로 추가된 노드를 200 ms 디바운스로 스캔한다. 무한 스크롤 피드(X, Reddit)가 대상이다. 우리 확장이 넣은 노드는 무시한다.

### 5.2 인라인 마크업 보호

문단 안의 링크·강조·코드를 번역 중 잃지 않기 위해, 모델에 보내기 전에 인라인 요소를 번호 태그로 치환한다.

```
원문 DOM : See <a href="/x">the <em>docs</em></a> and <code>npm i</code>.
전송 텍스트: See <1>the <2>docs</2></1> and <3/>.
```

- 여닫는 요소는 `<n>…</n>`, 내용을 번역하지 않을 요소(`code`, `kbd`, 이미지, 수식)는 통째로 `<n/>` 하나로 접는다.
- 모델에게 "번호 태그는 그대로 두고 개수와 짝을 유지하라"고 지시한다.
- 복원 시 번호가 빠졌거나 짝이 안 맞으면 그 문단만 **태그를 뺀 평문**으로 다시 요청해 평문 번역을 붙인다(링크는 잃지만 번역은 보여 준다).
- 속성(href 등)과 URL은 모델에 가지 않으므로 바뀔 수 없다.

Immersive Translate의 "리치 텍스트 모드"는 HTML 자체를 보내는 방식인데, 모델이 속성을 바꾸거나 태그를 닫지 않는 사고가 난다. 번호 태그 방식이 토큰도 적고 복원도 결정적이라 이쪽을 택한다.

### 5.3 배치·동시 실행·요청 제한(Scheduler)

| 항목 | 기본값 | 근거 |
|---|---|---|
| 배치 최대 글자 수 | 1,500자(원문 기준) | 응답 첫 바이트가 30초 안에 오게 유지하고, 한 배치가 실패해도 재시도 비용이 작다 |
| 배치 최대 문단 수 | 20개 | id 대조 실패율이 문단 수에 비례해 올라간다 |
| 동시 요청 수 | 클라우드 제공자 4, 로컬(Ollama 등) 1 | 개인 키의 분당 한도와 로컬 모델의 처리량 |
| 초당 요청 수 상한 | 5 | Immersive Translate 권장값과 같음 |
| 재시도 | 429·5xx·네트워크 오류에 지수 백오프 3회(1s·2s·4s, 지터 포함). `retry-after` 헤더가 있으면 그 값 우선 | |
| 우선순위 | 화면에 보이는 블록 > 위쪽 블록 > 아래쪽 블록. 호버·선택 요청은 큐 맨 앞 | 사용자가 읽는 곳부터 채워진다 |
| 취소 | 탭 닫힘·「원문 보기」·페이지 이동 시 그 탭의 큐를 비우고 진행 중 요청은 `AbortController`로 중단 | |

배치는 **인접한 문단끼리** 묶는다. 앞뒤 문단이 같은 요청에 들어가면 모델이 문맥을 보고 대명사·용어를 일관되게 옮긴다.

### 5.4 프롬프트 설계

**시스템 프롬프트(기본값, 사용자 편집 가능)**
```
You are a professional translator. Translate each item from {{from}} into {{to}}.
Rules:
- Output only the translation. No explanations, no notes.
- Keep every numbered tag like <1>…</1> and <2/> exactly as given, same count, same pairing.
- Do not translate code, URLs, product names, or proper nouns unless a common {{to}} form exists.
- Preserve line breaks and punctuation style.
- If an item is already in {{to}}, return it unchanged.
Page title for context: {{title}}
{{glossary}}
```

**사용자 메시지**: 문단 목록을 JSON으로 보낸다.
```json
{"items":[{"id":"b12","text":"See <1>the docs</1>."},{"id":"b13","text":"…"}]}
```

**응답 형식**: 같은 구조의 JSON을 강제한다.
- Anthropic: `output_config.format`(구조화 출력)에 `{items:[{id,text}]}` JSON Schema를 지정한다. 응답이 스키마를 벗어나지 않으므로 파싱 실패가 사라진다. assistant 프리필은 현행 모델에서 400 오류이므로 쓰지 않는다.
- OpenAI 호환: `response_format: {type:"json_schema", …}`를 지원하는 제공자는 그것을, 아니면 `{type:"json_object"}`를 쓰고 검증기에서 보완한다.

**플레이스홀더**: `{{from}}`·`{{to}}`·`{{title}}`·`{{glossary}}`(옵션 페이지의 용어집이 비어 있으면 빈 문자열). Immersive Translate와 이름을 맞춰 `{{text}}`도 지원해 사용자가 기존 프롬프트를 옮겨 올 수 있게 한다.

**검증기**: 응답 id 집합이 요청 id 집합과 같은가, 각 항목의 번호 태그 집합이 원문과 같은가를 본다. 어긋난 항목만 골라 단건 재요청하고, 2회 실패하면 원문 아래에 「번역 실패 · 다시 시도」 표시를 넣는다.

**프롬프트 캐시**: 시스템 프롬프트는 요청마다 같으므로 Anthropic은 `cache_control`을 붙인다. 페이지 제목처럼 바뀌는 값은 시스템 프롬프트 끝(캐시 경계 뒤)에 둔다.

### 5.5 제공자 어댑터

인터페이스 하나로 통일한다.
```ts
interface Provider {
  id: "anthropic" | "openai-compatible";
  translateBatch(req: BatchRequest, signal: AbortSignal): Promise<BatchResult>;
  listModels?(): Promise<string[]>;      // 옵션 페이지 모델 드롭다운용
  testConnection(): Promise<void>;       // 옵션 페이지 「연결 테스트」
}
```

| 어댑터 | 호출 방식 | 기본 모델 | 비고 |
|---|---|---|---|
| Anthropic | `@anthropic-ai/sdk`를 서비스 워커에서 사용(`dangerouslyAllowBrowser: true`, 키가 사용자 본인 것이므로 허용). `client.messages.create`, `output_config.format` 구조화 출력, `output_config.effort: "low"`(번역은 추론 깊이가 필요 없음) | `claude-opus-5-5` | 모델 목록은 `client.models.list()`로 가져온다. `stop_reason === "refusal"`이면 해당 배치를 실패 처리하고 사용자에게 사유 표시 |
| OpenAI 호환 | `fetch`로 `{baseUrl}/chat/completions` POST, `Authorization: Bearer`. 사용자가 base URL(끝이 `/v1`)과 모델명을 입력 | 제공자 프리셋에서 선택 | 프리셋: OpenAI, Gemini(OpenAI 호환 엔드포인트), DeepSeek, OpenRouter, Groq, Ollama(`http://localhost:11434/v1`), LM Studio, Claude Code·Codex 로컬 브리지(`tools/bridge`, 구독 CLI를 같은 형식으로 감쌈. 2026-11-09 추가, 개인 사용 한정) |

스트리밍은 쓰지 않는다. 배치가 1,500자 이하라 응답이 수 초 안에 오고, 문단 단위로 통째로 받아야 id 대조와 태그 복원이 단순하다. 단, 첫 바이트 30초 제한을 넘길 위험이 있는 느린 로컬 모델은 배치 크기를 500자로 자동 축소한다.

`host_permissions`에는 `https://api.anthropic.com/*`, `https://api.openai.com/*` 등 프리셋 도메인을 넣고, 사용자가 커스텀 base URL을 입력하면 `chrome.permissions.request`로 그 도메인을 추가 요청한다.

### 5.6 캐시

- 키: `sha256(provider + model + targetLang + promptVersion + normalizedText)`.
- 값: 번역문, 저장 시각.
- 저장소: `chrome.storage.local`, 상한 50 MB. LRU로 오래된 항목부터 삭제.
- 옵션: 세션만(탭 닫으면 삭제) / 영구 / 끔. 기본은 영구. 같은 페이지를 다시 열 때 API 비용이 0이 된다.
- 프롬프트를 편집하면 `promptVersion`이 바뀌어 캐시가 자연히 무효화된다.

### 5.7 렌더링

- 병기 모드: 원문 블록 바로 뒤에 같은 태그의 형제 노드를 만들고 `data-llmt-role="translation"`을 붙인다. 원문의 class·font를 상속받아 사이트 스타일과 어울리게 한다. 표 셀·리스트 항목처럼 형제 노드를 못 붙이는 곳은 원문 블록 안에 `<br>` + `<span>`으로 넣는다.
- 번역문만 모드: 원문 블록에 `data-llmt-hidden`을 붙여 숨기고, 원문은 DOM에 남겨 「원문 보기」로 즉시 복구한다.
- 스타일 프리셋: 기본(원문과 동일), 밑줄, 옅은 배경, 흐린 원문, 사용자 CSS.
- 확장 자체 UI(떠 있는 버튼·진행률·오류 토스트)는 Shadow DOM 안에 넣어 사이트 CSS와 충돌하지 않게 한다.
- 다크 모드: 사이트 배경 밝기를 `getComputedStyle`로 읽어 버튼 색을 고른다.

### 5.8 호버·선택 번역

- 호버: 옵션에서 켜면 Shift(변경 가능)를 누른 채 문단에 마우스를 올릴 때 그 블록 하나만 큐 맨 앞으로 보낸다. 결과는 병기 모드와 같은 방식으로 삽입한다.
- 선택: 텍스트를 드래그하면 선택 영역 끝에 작은 버튼이 뜨고, 누르면 떠 있는 카드에 번역을 보여 준다. 선택 영역은 DOM을 바꾸지 않는다.

### 5.9 옵션 페이지 정보 구조

1. **제공자**: 제공자 추가(프리셋 선택 또는 커스텀) · 이름 · base URL · API 키(여러 개면 쉼표 구분, 입력 후 마스킹) · 모델(드롭다운 + 직접 입력) · 「연결 테스트」 · 기본 제공자 지정.
2. **번역**: 대상 언어(기본 한국어) · 원문 언어(자동 감지 기본) · 기본 모드(병기/번역문만) · 스타일 프리셋 · 호버 단축키.
3. **프롬프트**: 시스템 프롬프트 편집기 · 플레이스홀더 설명 · 「기본값으로 되돌리기」 · 용어집(원어와 역어의 대응 표).
4. **사이트 규칙**: 규칙 목록(URL 패턴 · 모드 · 포함/제외 선택자) · 추가·삭제 · JSON 가져오기/내보내기.
5. **성능·비용**: 배치 크기 · 동시 요청 수 · 초당 요청 상한 · 캐시 모드 · 캐시 비우기 · 이번 달 추정 사용량(입력·출력 토큰 누적, 제공자가 usage를 돌려주면 그 값).
6. **백업**: 설정 전체 내보내기/가져오기(API 키 제외 옵션).

### 5.10 팝업

- 상단: 현재 탭 「번역」/「원문 보기」 토글, 진행률(12/48 문단).
- 중단: 표시 모드(병기·번역문만), 제공자·모델 빠른 전환, 대상 언어.
- 하단: 「이 사이트 항상 번역」 토글(켜면 호스트 권한 요청), 「옵션 열기」.

---

## 6. 비용 추정

사용자가 가장 먼저 물을 질문은 "한 페이지 번역에 얼마가 드나"이므로 기준을 적어 둔다. 영어 기사 1편을 3,000단어(약 4,000 토큰, 번역 출력도 비슷한 양)로 가정한다. 가격은 Anthropic 1차 API 공개 단가(2026-10 기준) 입력/출력 100만 토큰당 금액이다.

| 모델 | 입력 $/1M | 출력 $/1M | 기사 1편 비용 | 일상어 해석 |
|---|---|---|---|---|
| `claude-opus-5-5` | 4.00 | 20.00 | 약 $0.10 | 하루 30편이면 월 약 $90 |
| `claude-sonnet-5-5` | 2.00 | 10.00 | 약 $0.05 | 하루 30편이면 월 약 $45 |
| `claude-haiku-5-5` | 0.10 | 0.50 | 약 $0.0025 | 하루 30편이면 월 약 $2 |

- 시스템 프롬프트 캐시가 맞으면 입력 쪽이 더 내려간다.
- 기본 모델은 Opus 5.5로 두되, 옵션 페이지의 모델 드롭다운 옆에 이 표를 그대로 보여 줘 사용자가 품질과 비용을 보고 고르게 한다. 어떤 모델을 기본으로 둘지는 PM 결정 사항이다(§10).
- 호버·선택 번역 위주로 쓰면 비용은 위 표의 10분의 1 이하다.

---

## 7. 보안·개인정보

### 7.1 API 키
- 서비스 워커만 읽는다. 콘텐츠 스크립트·팝업·옵션 페이지로 키 값을 보내지 않는다(옵션 페이지는 저장만 하고 표시는 마스킹).
- `storage.local`에 저장. `storage.sync`는 Google 계정으로 올라가므로 기본 끔, 사용자가 명시적으로 켤 때만.
- 내보내기 파일에는 기본적으로 키를 제외한다.

### 7.2 페이지 데이터
- 제공자에게 보내는 것은 번역 대상 문단의 텍스트뿐이다. URL·속성·쿠키·페이지 전체 HTML은 보내지 않는다.
- 페이지 제목을 문맥으로 보내는 것은 옵션으로 끌 수 있게 한다.
- 「번역 안 함」 사이트 규칙으로 은행·사내 시스템을 제외하도록 옵션 페이지 첫 화면에 안내한다.

### 7.3 권한 최소화
- `permissions`: `activeTab`, `scripting`, `storage`, `contextMenus`, `alarms`(캐시 정리용).
- `host_permissions`: 제공자 프리셋 도메인만.
- `optional_host_permissions`: `<all_urls>`(「항상 번역」 사이트에만 요청), 커스텀 base URL.
- 스토어 배포 시 이 구성이면 "광범위 호스트 권한" 심사 항목을 피한다.

### 7.4 콘텐츠 스크립트 격리
- 페이지의 `window`에 아무것도 노출하지 않는다. 메시지는 `chrome.runtime` 포트만 쓴다.
- 삽입하는 번역문은 `textContent`로 넣고, 태그 복원은 원문 DOM 노드를 복제해 쓴다. 모델 응답을 `innerHTML`에 넣지 않는다(프롬프트 인젝션으로 스크립트가 섞여도 실행되지 않는다).

---

## 8. 기술 스택과 프로젝트 구조

| 항목 | 선택 | 이유 |
|---|---|---|
| 확장 프레임워크 | WXT | MV3 보일러플레이트·HMR·크롬/파이어폭스 동시 빌드를 제공한다. OpenRead가 같은 선택 |
| 언어 | TypeScript | |
| UI(팝업·옵션) | Preact 또는 Svelte 중 하나 | 번들 크기가 작다. React는 팝업에 과하다 |
| 스타일 | 일반 CSS + CSS 변수(라이트·다크) | 콘텐츠 스크립트 주입분은 Shadow DOM 안 인라인 CSS |
| 테스트 | Vitest(스캐너·보호기·검증기·Scheduler 단위 테스트), Playwright(확장 로드 후 샘플 페이지 E2E) | |
| 린트 | ESLint + Prettier | |

```
llm-translate-extension/
├── docs/design.md                 # 이 문서
├── wxt.config.ts
├── package.json
├── src/
│   ├── entrypoints/
│   │   ├── background.ts          # 서비스 워커
│   │   ├── content.ts             # 콘텐츠 스크립트
│   │   ├── popup/                 # 팝업 UI
│   │   └── options/               # 옵션 페이지
│   ├── background/
│   │   ├── scheduler.ts           # 큐·배치·동시성·재시도
│   │   ├── providers/
│   │   │   ├── types.ts
│   │   │   ├── anthropic.ts
│   │   │   └── openai-compatible.ts
│   │   ├── prompt.ts              # 템플릿 조립·플레이스홀더
│   │   ├── validator.ts           # id·태그 검증
│   │   └── cache.ts
│   ├── content/
│   │   ├── scanner.ts             # 블록 수집·제외 규칙·본문 판별
│   │   ├── markup.ts              # 번호 태그 치환·복원
│   │   ├── renderer.ts            # 병기·번역문만·복구
│   │   ├── observers.ts           # Intersection·Mutation
│   │   ├── hover.ts / selection.ts
│   │   └── ui/                    # Shadow DOM 버튼·토스트
│   ├── shared/
│   │   ├── messages.ts            # 메시지 타입
│   │   ├── settings.ts            # 설정 스키마·기본값·마이그레이션
│   │   └── site-rules.ts
│   └── assets/
└── tests/
    ├── unit/
    └── e2e/fixtures/              # 샘플 HTML(기사·표·리스트·무한 스크롤)
```

---

## 9. 구현 단계

| 단계 | 범위 | 완료 조건 |
|---|---|---|
| 1. 뼈대 | WXT 프로젝트, manifest, 서비스 워커↔콘텐츠 포트 통신, 옵션 페이지에 Anthropic 키·모델 저장, 「연결 테스트」 | 옵션에서 키를 넣고 테스트 버튼이 성공을 표시한다 |
| 2. 핵심 번역 | 스캐너·마크업 보호·Scheduler·Anthropic 어댑터·검증기·병기 렌더러·팝업 토글 | 영어 기사 1편이 병기로 번역되고, 링크·강조가 보존되며, 「원문 보기」로 복구된다 |
| 3. 품질·성능 | 화면 우선 지연 번역, MutationObserver, 캐시, 재시도·취소, 진행률, 번역문만 모드, 스타일 프리셋 | 무한 스크롤 피드에서 새 글이 자동 번역되고, 같은 페이지 재방문 시 API 호출이 0건이다 |
| 4. 제공자 확장 | OpenAI 호환 어댑터, 프리셋 7종, 커스텀 base URL 권한 요청, 키 여러 개 순환 | Ollama 로컬 모델과 OpenRouter로 같은 페이지가 번역된다 |
| 5. 편의 기능 | 호버 번역, 선택 번역, 사이트 규칙(항상/안 함/선택자), 단축키, 우클릭 메뉴, 용어집 | 규칙을 켠 사이트가 열리자마자 번역되고, 은행 사이트는 번역되지 않는다 |
| 6. 마무리 | 설정 가져오기/내보내기, 사용량 추정, 다크 모드, 파이어폭스 빌드 확인, E2E 테스트 | Playwright E2E 5종(기사·표·리스트·동적·제외 규칙) 통과 |

2차 이후 후보: PDF(pdf.js 뷰어 위에 텍스트 레이어 병기), YouTube 자막(자막 DOM 훅), 입력창 번역, 이미지 OCR.

---

## 10. 결정이 필요한 항목(PM 소관)

아래는 설계를 바꾸지는 않지만 기본값을 정해야 구현을 시작할 수 있는 항목이다. 각 항목에 현재 초안값을 적어 두었으니 다르면 바꿔 달라.

| 항목 | 현재 초안값 | 대안과 감수할 것 |
|---|---|---|
| 기본 모델 | `claude-opus-5-5` | Haiku 5.5로 두면 비용이 40분의 1이지만 긴 문장·전문 용어 번역 품질이 떨어진다. 옵션에서 바꿀 수 있으므로 기본값만의 문제다 |
| 1차 지원 제공자 | Anthropic + OpenAI 호환 | Anthropic만 두면 4단계가 빠져 2주 정도 줄지만, Ollama 로컬·OpenRouter 사용이 막힌다 |
| 배포 방식 | 개발자 모드 로드(zip 배포) | 스토어 배포는 심사 2~7일과 개인정보 처리 방침 페이지가 추가된다 |
| 캐시 기본 | 영구(50 MB) | 세션만으로 두면 디스크를 안 쓰지만 재방문마다 비용이 든다 |
| 페이지 제목 문맥 전송 | 켬 | 끄면 번역 일관성이 조금 떨어지는 대신 제공자에 보내는 정보가 문단 텍스트뿐이 된다 |

---

## 참고 자료

- Immersive Translate 사용 설명: https://immersivetranslate.com/docs/usage/
- Immersive Translate 프롬프트 설정: https://immersivetranslate.com/en/docs/prompts/
- Immersive Translate OpenAI 설정: https://immersivetranslate.com/en/docs/services/openai/
- Chrome 확장 cross-origin 요청: https://developer.chrome.com/docs/extensions/mv3/xhr
- Chrome 확장 서비스 워커 수명: https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle
- 오픈소스 유사 프로젝트: Margin Read https://github.com/linyiru/margin-read · OpenRead https://github.com/uxgnod/openread
