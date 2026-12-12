# ERP AI Browser (시제품)

로그인하면 조직 ERP가 맨 앞 고정 탭으로 열리고, 나머지 탭은 AI 옆 창이 붙은 일반 브라우저로 쓰는 Windows용 Electron 앱입니다.
설계안: 「ERP 전용 AI 브라우저 설계안」(Claude Doc).

## 들어 있는 것

| 기능 | 상태 |
| --- | --- |
| ERP 고정 탭 (smb-tax-erp.vercel.app, 맨 왼쪽, 닫기 불가) | 동작 |
| ERP 로그인 | ERP 자체 로그인 화면을 그대로 씀. 브라우저는 비밀번호를 다루지 않음 |
| 로그인 유지 | ERP 파티션(`persist:erp`)에 저장되어 다시 켜도 유지 |
| 일반 탭 열기·닫기, 주소창(주소 또는 검색어), 뒤로·앞으로·새로고침 | 동작 |
| 저장소 분리 | ERP 탭 `persist:erp`, 일반 탭 `persist:web`. 쿠키·localStorage가 서로 안 보임 |
| 주소 규칙 | ERP 탭은 ERP 주소와 `*.supabase.co`만. 밖으로 가는 링크는 새 일반 탭으로. 일반 탭에서 ERP 주소로 가면 ERP 탭으로 |
| 새 창 요청(window.open, target=_blank) | 탭으로 열림 |
| 다운로드 | ERP는 `문서\ERP` 폴더에 바로 저장(이름 겹치면 (1), (2)), 일반 탭은 저장 창 |
| 권한 요청(위치·카메라·알림 등) | 모두 거절. 클립보드 쓰기·전체화면만 허용 |
| 크롬으로 열기 | 설치된 크롬으로 지금 페이지를 염. 크롬이 없으면 기본 브라우저 |
| ERP 로그아웃 버튼 | ERP 파티션의 쿠키·저장소만 지우고 로그인 화면으로 |
| AI 옆 창: 대화, 이 페이지 요약, ERP 화면 설명 | 화면과 요청 코드 완성. **AI 서버 함수 연결 전** (아래 참고) |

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

`dist` 폴더에 설치 파일(`ERP AI Browser Setup 0.1.0.exe`)과 설치 없이 실행하는 파일(`ERP AI Browser 0.1.0.exe`)이 생깁니다.
코드 서명을 하지 않아서 처음 실행할 때 Windows가 "PC 보호" 경고를 띄웁니다. 내부 시험용이면 "추가 정보 → 실행"으로 엽니다.

## 설정

기본 설정은 `config.json`에 있고, PC별로 바꿀 때는 `%APPDATA%\ERP AI Browser\config.json`에 바꿀 항목만 적으면 덮어씁니다.

| 항목 | 뜻 |
| --- | --- |
| `erpUrl` | ERP 운영 주소 |
| `erpExtraHostSuffixes` | ERP 탭에서 함께 열어도 되는 주소(기본 `.supabase.co`) |
| `searchUrl` | 주소창에 검색어를 넣었을 때 쓰는 검색 주소 |
| `aiEndpoint` | AI 서버 함수 주소. 비어 있으면 AI 옆 창은 "연결 전"으로 동작 |
| `aiApiKeyHeader` | 서버 함수 게이트웨이가 `apikey` 헤더를 요구할 때 넣는 공개(anon) 키. AI 회사 키가 아님 |
| `maxPageChars` | AI에 보낼 페이지 글 최대 글자 수 |

AI 회사 키(OpenAI·Anthropic 등)는 이 앱이나 PC에 두지 않습니다.

## AI 서버 함수 약속 (3번 작업에서 만들 것)

브라우저는 `aiEndpoint`로 아래처럼 보냅니다. 서버 함수는 ERP의 기존 회사별 AI 키(ai_connections)를 써서 답하고, 누가 무엇을 물었는지 기록합니다.

```
POST {aiEndpoint}
Authorization: Bearer <ERP 로그인 토큰>
Content-Type: application/json

{
  "mode": "chat" | "summarize" | "explain_erp",
  "question": "사용자 질문(대화일 때)",
  "tabKind": "erp" | "web" | null,
  "page": { "url": "...", "title": "...", "text": "탭의 글(최대 maxPageChars)" },
  "client": "erp-ai-browser/0.1"
}

200 → { "answer": "..." }
오류 → { "error": "사용자에게 보여 줄 문장" }
```

- 탭의 글은 사용자가 옆 창에서 버튼을 누르거나 보내기를 누를 때만 읽습니다. ERP 화면은 "ERP 화면 설명" 버튼으로만 읽습니다.
- ERP 로그인 토큰은 ERP 탭의 localStorage(`sb-*-auth-token`)에서 요청할 때마다 읽고 저장하지 않습니다.

## 구조

```
src/main/main.js      창, 파티션, 다운로드, 단축키, 셸과의 통로
src/main/tabs.js      탭 관리(탭 하나 = WebContentsView 하나), 주소 규칙 적용
src/main/policy.js    ERP 주소 판별, 주소창 입력 처리 (시험: test/policy.test.js)
src/main/ai.js        탭 글 읽기, AI 서버 함수 호출
src/preload/          셸 화면에만 붙는 통로 (웹 탭에는 Node 기능 없음)
src/renderer/         탭 줄, 주소창, AI 옆 창 화면
```

웹 탭은 모두 `contextIsolation`, `sandbox`, `nodeIntegration: false`로 열려 웹 페이지가 PC 기능에 손대지 못합니다.

## 아직 비어 있는 것

- **AI 서버 함수**: 위 약속대로 동작하는 Supabase 서버 함수(새로 만들지, ai-report를 넓힐지 3번에서 결정).
- **회사 이름 표시**: ERP에서 고른 회사 이름을 상단에 띄우는 부분. ERP 소스를 보고 3번에서 연결.
- **ERP 자체 로그아웃 감지**: 지금은 브라우저의 "ERP 로그아웃" 버튼으로 지움. ERP 화면에서 로그아웃할 때 함께 지우는 연결은 3번에서.
- **ERP 로그인 토큰 위치 확인**: `sb-*-auth-token` 방식이 맞는지 3번에서 확인.
- 빠진 것(설계안대로): 자동 업데이트, 코드 서명, Mac 버전, 2·3순위 AI 기능, 북마크·방문 기록.
