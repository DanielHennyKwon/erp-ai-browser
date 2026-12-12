# ERP AI Browser (시제품)

로그인하면 조직 ERP가 맨 앞 고정 탭으로 열리고, 나머지 탭은 AI 옆 창이 붙은 일반 브라우저로 쓰는 Windows용 Electron 앱입니다.
설계안: 「ERP 전용 AI 브라우저 설계안」(Claude Doc).

## 들어 있는 것

| 기능 | 상태 |
| --- | --- |
| ERP 고정 탭 (smb-tax-erp.vercel.app, 맨 왼쪽, 닫기 불가) | 동작 |
| ERP 로그인 | ERP 자체 로그인 화면(아이디+비밀번호)을 그대로 씀. 브라우저는 비밀번호를 다루지 않음 |
| 상단 회사 이름 | ERP에 로그인한 사람과 ERP에서 고른 회사를 주소창 오른쪽에 띄움. ERP에서 회사를 바꾸면 따라 바뀜 |
| ERP 자체 로그아웃 감지 | ERP 화면에서 로그아웃하면 상단 표시가 "ERP 로그인 전"으로 바뀌고 알림을 띄움 |
| 로그인 유지 | ERP 파티션(`persist:erp`)에 저장되어 다시 켜도 유지 |
| 일반 탭 열기·닫기, 주소창(주소 또는 검색어), 뒤로·앞으로·새로고침 | 동작 |
| 저장소 분리 | ERP 탭 `persist:erp`, 일반 탭 `persist:web`. 쿠키·localStorage가 서로 안 보임 |
| 주소 규칙 | ERP 탭은 ERP 주소와 `*.supabase.co`만. 밖으로 가는 링크는 새 일반 탭으로. 일반 탭에서 ERP 주소로 가면 ERP 탭으로 |
| 새 창 요청(window.open, target=_blank) | 탭으로 열림 |
| 다운로드 | ERP는 `문서\ERP` 폴더에 바로 저장(이름 겹치면 (1), (2)), 일반 탭은 저장 창 |
| 권한 요청(위치·카메라·알림 등) | 모두 거절. 클립보드 쓰기·전체화면만 허용 |
| 크롬으로 열기 | 설치된 크롬으로 지금 페이지를 염. 크롬이 없으면 기본 브라우저 |
| ERP 로그아웃 버튼 | ERP 파티션의 쿠키·저장소만 지우고 로그인 화면으로 |
| AI 옆 창: 대화, 이 페이지 요약, ERP 화면 설명 | ERP 서버 함수 `ai-browser`로 보냄. 회사가 ERP에 연결해 둔 AI 계정으로 답함. **함수는 ERP 쪽 배포 전** (아래 참고) |

단축키: `Ctrl+T` 새 탭, `Ctrl+W` 탭 닫기, `Ctrl+L` 주소창, `Ctrl+1` ERP 탭, `F5` 새로고침, `Alt+←/→` 뒤로/앞으로, `Ctrl+Shift+A` AI 옆 창, `F12` 탭 개발자 도구.

## Windows에서 실행하기

1. [Node.js LTS](https://nodejs.org/) (22 이상)와 Git을 설치합니다.
2. 명령 프롬프트(또는 PowerShell)에서:

   ```
   git clone https://github.com/DanielHennyKwon/erp-ai-browser.git
   cd erp-ai-browser
   npm install
   npm start
   ```

3. 창이 뜨면 ERP 탭에서 평소처럼 로그인합니다.

시험(주소 규칙): `npm test`

## Windows 설치 파일 만들기

```
npm run dist:win
```

`dist` 폴더에 설치 파일(`ERP AI Browser Setup 0.2.0.exe`)과 설치 없이 실행하는 파일(`ERP AI Browser 0.2.0.exe`)이 생깁니다.
코드 서명을 하지 않아서 처음 실행할 때 Windows가 "PC 보호" 경고를 띄웁니다. 내부 시험용이면 "추가 정보 → 실행"으로 엽니다.

## 설정

기본 설정은 `config.json`에 있고, PC별로 바꿀 때는 `%APPDATA%\ERP AI Browser\config.json`에 바꿀 항목만 적으면 덮어씁니다.

| 항목 | 뜻 |
| --- | --- |
| `erpUrl` | ERP 운영 주소 |
| `erpExtraHostSuffixes` | ERP 탭에서 함께 열어도 되는 주소(기본 `.supabase.co`) |
| `erpSupabaseUrl` | ERP 데이터베이스(Supabase) 주소. 회사 이름을 물을 때 씀 |
| `erpPublishableKey` | ERP 화면에 이미 들어 있는 공개 키(publishable). AI 회사 키가 아님 |
| `searchUrl` | 주소창에 검색어를 넣었을 때 쓰는 검색 주소 |
| `aiEndpoint` | AI 서버 함수 주소(`…/functions/v1/ai-browser`). 비어 있으면 AI 옆 창은 "연결 전"으로 동작 |
| `maxPageChars` | AI에 보낼 페이지 글 최대 글자 수 |

AI 회사 키(OpenAI·Anthropic 등)는 이 앱이나 PC에 두지 않습니다.

## ERP 로그인 연동 (smb-tax-erp 소스 확인 결과)

- ERP 로그인은 아이디+비밀번호입니다. ERP가 내부적으로 `아이디@id.smb-tax-erp.vercel.app` 이메일로 Supabase에 로그인합니다.
- 로그인 정보는 ERP 탭 저장소의 `smb-tax-erp-auth`에 있습니다(Supabase 기본 이름 `sb-*-auth-token`이 아님). 브라우저는 AI 요청이나 상단 표시를 갱신할 때만 여기서 토큰을 읽고, 파일에 남기지 않습니다. ERP 화면이 열려 있는 동안 ERP가 토큰을 스스로 갱신합니다.
- ERP에서 고른 회사는 `smbtax-curbiz`(회사 id)에 있습니다. 없으면 대표 회사, 그다음 첫 회사입니다(ERP와 같은 규칙).
- 회사 이름은 사용자 토큰으로 ERP 데이터베이스에 `profiles`(내 이름)와 `companies`(내 회사)만 묻습니다. 행 단위 보안 때문에 내 것만 보입니다.

## AI 서버 함수 `ai-browser` (ERP 저장소)

ERP 저장소 `supabase/functions/ai-browser`에 있습니다. 사용 기록표는 `supabase/migrations/019_ai_browser_logs.sql`.

```
POST {aiEndpoint}
Authorization: Bearer <ERP 로그인 토큰>
apikey: <erpPublishableKey>
Content-Type: application/json

{
  "mode": "chat" | "summarize" | "explain_erp",
  "question": "사용자 질문(대화일 때)",
  "tabKind": "erp" | "web" | null,
  "page": { "url": "...", "title": "...", "text": "탭의 글(최대 maxPageChars)" },
  "company_id": "ERP에서 고른 회사 id",
  "client": "erp-ai-browser/0.2"
}

200 → { "answer": "...", "model": "...", "via": "openrouter" | "operator" }
오류 → { "error": "사용자에게 보여 줄 문장", "code": "no_ai" | "no_company" | "not_ready" | ... }
```

- AI 계정: 그 회사가 ERP에 연결한 OpenRouter 계정. 없으면 ERP AI 이용(월 구독) 중일 때 운영자 계정. 운영자는 운영자 계정.
- 권한: 그 회사의 승인된 구성원(이용중)이거나 운영자.
- 한도: 사람당 하루 200번, ERP AI 이용 회사는 회사당 하루 100번.
- 기록: 누가, 어느 회사로, 어떤 방식(대화·요약·ERP 설명), 어느 사이트(호스트 이름만), 글자 수, 모델. 페이지 글과 질문 내용은 저장하지 않습니다.
- 탭의 글은 사용자가 옆 창에서 버튼이나 보내기를 누를 때만 읽습니다. ERP 화면은 "ERP 화면 설명" 버튼으로만 읽습니다.

## 구조

```
src/main/main.js      창, 파티션, 다운로드, 단축키, 셸과의 통로
src/main/tabs.js      탭 관리(탭 하나 = WebContentsView 하나), 주소 규칙 적용
src/main/policy.js    ERP 주소 판별, 주소창 입력 처리 (시험: test/policy.test.js)
src/main/ai.js        탭 글 읽기, AI 서버 함수 호출
src/main/erp-session.js  ERP 로그인 상태·고른 회사 읽기, 상단 표시 (시험: test/erp-session.test.js)
src/preload/          셸 화면에만 붙는 통로 (웹 탭에는 Node 기능 없음)
src/renderer/         탭 줄, 주소창, AI 옆 창 화면
```

웹 탭은 모두 `contextIsolation`, `sandbox`, `nodeIntegration: false`로 열려 웹 페이지가 PC 기능에 손대지 못합니다.

## 아직 비어 있는 것

- **ERP 쪽 반영**: `ai-browser` 함수 배포와 019 기록표 적용은 승인 후. 그 전에는 AI 옆 창이 "ERP 쪽 AI 서버 함수가 아직 배포되지 않았습니다"라고 답합니다.
- 실제 ERP 로그인 화면으로 Windows에서 끝까지 눌러 보는 시험(작업 환경에서는 ERP 주소 접속이 막혀 있음).
- 빠진 것(설계안대로): 자동 업데이트, 코드 서명, Mac 버전, 2·3순위 AI 기능, 북마크·방문 기록.
