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
| AI 옆 창: 대화, 이 페이지 요약, ERP 화면 설명 | ERP 서버 함수 `ai-browser`로 보냄. 회사가 ERP에 연결해 둔 AI 계정으로 답함 (아래 참고). ERP 화면은 왼쪽 메뉴를 빼고 본문만 읽음 |
| 웹 ↔ ERP 비교 | 앞에 띄운 일반 탭(은행·홈택스 조회 결과, 거래처가 보낸 자료 등)과 ERP 탭 화면을 AI가 맞춰 보고, 같은 것·다른 것(차액)·한쪽에만 있는 것을 표로 정리. 아래 칸에 "거래처 잔액"처럼 기준을 적으면 그 기준으로 비교 |
| 표 → 엑셀 | 지금 탭의 표를 모두 읽어 시트 하나에 표 하나씩 .xlsx로 저장(금액은 숫자 칸, 첫 줄 굵게·틀 고정). AI나 서버로 보내지 않고 이 PC에만 저장. ERP 탭은 `문서\ERP`, 일반 탭은 `다운로드`가 기본 위치 |
| AI 답 정리 | 답을 소제목·목록·표로 보여 줌. [답 복사], 답에 표가 있으면 [답의 표 → 엑셀] |
| **북마크 (0.5)** | ERP에 로그인하면 그 사람의 북마크가 열립니다(사람마다 따로, 이 PC에만 암호화 저장). 주소창 옆 ☆로 넣기·빼기, [북마크 ▾] 메뉴에서 바로 열기. **가져오기**: 이 PC에 설치된 크롬·엣지·웨일의 북마크를 바로 읽어 오거나, 어느 브라우저에서든 내보낸 북마크 HTML 파일. **내보내기**: 표준 북마크 HTML 파일(크롬·엣지·웨일·파이어폭스에서 읽힘). 가져올 때 이미 있는 주소는 빼고 날짜가 붙은 폴더에 넣습니다 |
| **비밀번호 보관함 (0.5)** | 일반 탭에서 로그인하면 "보관함에 암호화해 저장할까요?"를 묻고, 다음에 그 사이트에 가면 [채우기]를 띄웁니다. 보기·고치기·지우기·가져오기(크롬 등에서 내보낸 비밀번호 CSV)·내보내기는 **휴대폰 본인인증**을 거쳐야 열립니다. 아래 "비밀번호 보관함 지키는 방법" 참고 |
| **AI에게 맡기기 (0.4)** | 옆 창 [맡기기]에 할 일을 적으면 AI가 지금 탭을 읽고 한 단계씩 클릭·입력·고르기·스크롤·이동을 합니다. [물어보기]에 "안 읽은 메일 열어 줘"처럼 시켜도 맡기기로 넘어갑니다(0.4.1). 웹메일·그룹웨어처럼 목록 줄을 눌러 여는 화면과 안쪽 화면(iframe)도 누를 수 있습니다(0.4.1). 아래 "맡기기 안전장치" 참고 |

### 맡기기 안전장치

- 한 번에 한 단계만. 매 단계 탭을 새로 읽어(누를 수 있는 곳에 번호를 붙인 목록 + 화면 글) ERP 서버 함수 `ai-browser`의 대화(chat) 요청으로 다음 단계를 묻습니다. 서버는 바꾸지 않았습니다.
- 누르기 전에 화면에 보라색 상자(보통)나 빨간 상자(되돌리기 어려움)로 누를 곳을 보여 주고, 옆 창의 카드에서 [실행]·[건너뛰기]·[멈추기]를 고릅니다.
- **ERP 탭**의 클릭·입력·고르기는 언제나 먼저 묻습니다. ERP 탭의 제출 단추와 Enter로 보내기는 빨간 경고입니다.
- **저장·삭제·제출·전송·신고·납부·결제·이체·승인·확정·등록** 같은 글자의 단추는 어느 탭에서든 빨간 경고와 함께 확인받습니다.
- 입력은 일반 탭에서도 늘 확인받습니다. [안전한 단계는 묻지 않기]를 켜면 스크롤, 페이지 이동, 일반 탭의 평범한 링크·단추만 묻지 않고 진행합니다.
- 비밀번호·카드번호·주민번호 칸에는 입력하지 않고, 사용자가 직접 입력한 뒤 [계속]을 누르게 합니다.
- 페이지 안에 적힌 지시는 따르지 않도록 AI에 알려 주고, AI 답은 정해진 동작(JSON) 하나만 받아들입니다. `javascript:`·`file:` 주소로는 이동하지 않습니다.
- 최대 20단계. 맡긴 탭에 보라색 테두리와 "AI가 이 탭에서 일하는 중" 표시가 뜨고, 탭 줄에 `AI` 표시가 붙습니다. 그동안 다른 탭을 써도 됩니다.
- 한 단계가 AI 요청 한 번이므로 하루 사용 한도(사용자당 200번)에 같이 셉니다.

### 비밀번호 보관함 지키는 방법

- **저장 위치**: 이 PC의 앱 데이터 폴더(`%APPDATA%\ERP AI Browser\profiles\…`)에 ERP 사용자별로 따로. 파일은 모두 Windows 암호화(DPAPI)로 잠겨 있어 다른 Windows 계정·다른 PC에서는 열리지 않습니다. 암호화를 쓸 수 없는 PC에서는 아무것도 저장하지 않습니다.
- **어디로도 보내지 않음**: 비밀번호는 ERP 서버와 AI로 보내지 않습니다. AI 옆 창과 맡기기는 탭 글만 읽고, 보관함 창은 읽지 못합니다. 보관함 창에서는 개발자 도구가 열리지 않습니다.
- **ERP 로그인한 사람만**: ERP 서버가 로그인을 확인해 준 사람의 보관함만 열리고, ERP에서 로그아웃하면 닫히고 다시 잠깁니다.
- **보기·고치기·지우기·가져오기·내보내기**: 휴대폰 본인인증. ERP의 본인인증 서버 함수(`identity`, 가입 때 쓰는 것)를 그대로 부르고, **ERP 계정에 저장된 휴대폰번호**로만 인증합니다(다른 번호로는 안 열림). 한 번 풀면 5분, 쓰는 동안 연장, [지금 잠그기].
- **⚠ 지금 ERP 본인인증은 시험용**입니다. 문자를 보내지 않고 인증번호를 화면에 보여 주므로 이것만으로는 누구나 통과할 수 있습니다. 그래서 시험용인 동안에는 **PC 확인**(Windows Hello의 PIN·지문·얼굴, Windows Hello가 없는 PC는 보관함 비밀번호)을 함께 받습니다. 본인인증 업체(포트원 등) 계약이 끝나 ERP가 실제 인증으로 바뀌면 휴대폰 인증만으로 열리고, 그때는 브라우저 안에 업체 인증 창이 뜹니다.
- **자동 채우기**: 앱을 켠 뒤 처음 한 번 본인 확인(PC 확인만으로도 됨)을 하면, 앱을 끄거나 ERP에서 로그아웃할 때까지 [채우기]가 됩니다. 확인 전에는 그 사이트에 저장된 로그인 개수만 보이고 아이디도 보이지 않습니다. 채우기는 저장한 사이트(www 유무만 같게 봄)에만 됩니다.
- **저장하는 것**: https 사이트의 로그인만. ERP 탭(ERP 자체 로그인)은 저장하지 않습니다. 다른 브라우저의 비밀번호 저장소를 직접 열지는 않습니다(옮기려면 그 브라우저에서 CSV로 내보낸 뒤 가져오기).
- **처음 저장 전에**: Windows Hello가 없는 PC는 보관함 비밀번호(6자 이상)를 먼저 정해야 저장됩니다. 5번 틀리면 1분부터 기다리게 합니다.
- **복사**: [복사]한 비밀번호는 30초 뒤 클립보드에서 지웁니다. CSV 내보내기 파일은 암호화되지 않으니 옮긴 뒤 지우세요.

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

시험(주소 규칙, 엑셀 파일, ERP 세션): `npm test`

## 직원용 설치 안내

Node.js나 Git 없이 설치 파일만 받아서 씁니다.

### 1. 설치 파일 받기

- **정식판:** 저장소의 **Releases**에서 가장 위 버전을 열고 `ERP-AI-Browser-Setup.exe`(또는 `ERP-AI-Browser-Setup-버전.exe`)를 받습니다.
  저장소를 공개로 바꾸면 GitHub 계정 없이 누구나 이 주소로 최신판을 받습니다: `https://github.com/DanielHennyKwon/erp-ai-browser/releases/latest/download/ERP-AI-Browser-Setup.exe`
  저장소가 비공개인 동안은 저장소 권한이 있는 GitHub 계정으로만 받을 수 있습니다.
- **최신 시험판:** **Actions** → **Windows 설치 파일** → 맨 위 초록색 실행을 열고, 아래 **Artifacts**의 `ERP-AI-Browser-windows`를 받아 압축을 풉니다. 이 파일은 30일 뒤 지워집니다.

**새 버전 올리기(관리자):** `package.json`의 버전을 올려 main에 합친 뒤, GitHub 웹에서 **Releases → Draft a new release → Choose a tag**에 `v버전`(예: `v0.4.0`)을 새로 적고 **Publish release**를 누릅니다. 10분쯤 뒤 설치 파일이 그 릴리스에 붙습니다. PC에서 `git tag v0.4.0 && git push origin v0.4.0`으로 해도 됩니다.

두 가지 파일이 있습니다.

| 파일 | 쓰임 |
| --- | --- |
| `ERP-AI-Browser-Setup-버전.exe` | 설치판. 시작 메뉴와 바탕 화면에 바로 가기가 생깁니다. 보통 이것을 씁니다 |
| `ERP-AI-Browser-Portable-버전.exe` | 설치 없이 바로 실행. USB나 잠깐 쓰는 PC용 |

`SHA256SUMS.txt`에는 파일 확인값이 있습니다. 받은 파일이 맞는지 보려면 PowerShell에서 `Get-FileHash .\파일이름.exe`를 실행해 값을 비교합니다.

### 2. 설치하기

1. `ERP-AI-Browser-Setup-버전.exe`를 두 번 누릅니다.
2. **"Windows의 PC 보호"** 파란 창이 뜨면 **추가 정보**를 누른 뒤 **실행**을 누릅니다. 아직 코드 서명을 하지 않은 앱이라 뜨는 창입니다(아래 "코드 서명" 참고).
3. 설치 화면에서 **설치 위치**를 확인하고 **설치**를 누릅니다. 내 계정에만 설치되므로 관리자 권한이 없어도 됩니다.
4. 바탕 화면의 **ERP AI Browser**로 엽니다.

회사 백신이 막으면 전산 담당자에게 이 파일을 허용 목록에 넣어 달라고 요청합니다.

### 3. 처음 쓰기

1. 앱을 열면 맨 왼쪽 **ERP 탭**에 ERP 로그인 화면이 나옵니다. 평소 ERP 아이디와 비밀번호로 로그인합니다.
2. 주소창 오른쪽에 내 이름과 회사 이름이 보이면 연결된 것입니다.
3. `Ctrl+T`로 일반 탭을 열어 보통 브라우저처럼 씁니다.
4. `Ctrl+Shift+A`로 AI 옆 창을 열어 질문하거나 "이 페이지 요약", "ERP 화면 설명"을 누릅니다.

### 새 버전으로 바꾸기

새 설치 파일을 받아 다시 설치하면 덮어씁니다. 로그인 상태와 설정은 그대로 남습니다. (자동 업데이트는 아직 없습니다.)

### 지우기

Windows **설정 → 앱 → 설치된 앱**에서 **ERP AI Browser**를 제거합니다.

### 코드 서명

설치 파일은 아직 코드 서명이 없습니다. 그래서 Windows SmartScreen이 "알 수 없는 게시자"로 경고합니다. 경고를 없애려면 코드 서명 인증서(유료)를 사서 빌드에 넣어야 합니다.

## 설치 파일 만드는 법 (관리자용)

- **자동:** `main`에 올라가거나 끌어오기 요청(PR)이 열릴 때마다 GitHub Actions의 **Windows 설치 파일** 작업이 Windows에서 시험을 돌리고 설치 파일을 만들어 Artifacts에 올립니다(30일 보관). Actions 화면에서 **Run workflow**로 직접 돌릴 수도 있습니다.
- **정식판 내기:** `package.json`의 `version`을 올려 `main`에 반영한 뒤, 같은 번호로 `v`를 붙인 태그(예: `v0.3.0`)를 올립니다. 작업이 설치 파일을 만들고 이 비공개 저장소 안에 Release를 만듭니다. 태그와 `version`이 다르면 멈춥니다. 저장소가 공개 상태면 Release를 만들지 않습니다.

  ```
  git tag v0.3.0
  git push origin v0.3.0
  ```

- **내 PC에서:** `npm run dist:win`을 실행하면 `dist` 폴더에 두 파일이 생깁니다(Windows에서만).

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
  "mode": "chat" | "summarize" | "explain_erp" | "compare",
  "question": "사용자 질문(대화일 때)",
  "tabKind": "erp" | "web" | null,
  "page": { "url": "...", "title": "...", "text": "탭의 글(최대 maxPageChars)" },
  "erp_page": { "url": "...", "title": "...", "text": "ERP 화면 글 (compare일 때만)" },
  "company_id": "ERP에서 고른 회사 id",
  "client": "erp-ai-browser/0.3"
}

200 → { "answer": "...", "model": "...", "via": "openrouter" | "operator" }
오류 → { "error": "사용자에게 보여 줄 문장", "code": "no_ai" | "no_company" | "not_ready" | ... }
```

- AI 계정: 그 회사가 ERP에 연결한 OpenRouter 계정. 없으면 ERP AI 이용(월 구독) 중일 때 운영자 계정. 운영자는 운영자 계정.
- 권한: 그 회사의 승인된 구성원(이용중)이거나 운영자.
- 한도: 사람당 하루 200번, ERP AI 이용 회사는 회사당 하루 100번.
- 기록: 누가, 어느 회사로, 어떤 방식(대화·요약·ERP 설명·비교), 어느 사이트(호스트 이름만), 글자 수, 모델. 페이지 글과 질문 내용은 저장하지 않습니다.
- 탭의 글은 사용자가 옆 창에서 버튼이나 보내기를 누를 때만 읽습니다. ERP 화면은 "ERP 화면 설명"과 "웹 ↔ ERP 비교" 버튼으로만 읽습니다.
- "표 → 엑셀"과 "답의 표 → 엑셀"은 서버를 부르지 않습니다. 파일은 이 PC에만 저장됩니다.

## 구조

```
src/main/main.js      창, 파티션, 다운로드, 단축키, 셸과의 통로
src/main/tabs.js      탭 관리(탭 하나 = WebContentsView 하나), 주소 규칙 적용
src/main/policy.js    ERP 주소 판별, 주소창 입력 처리 (시험: test/policy.test.js)
src/main/ai.js        탭 글 읽기, AI 서버 함수 호출
src/main/erp-session.js  ERP 로그인 상태·고른 회사 읽기, 상단 표시 (시험: test/erp-session.test.js)
src/main/tables.js    화면의 표 읽기(colspan·rowspan 펼침), 저장 파일 이름
src/main/xlsx.js      표 → .xlsx 파일 만들기(바깥 라이브러리 없음) (시험: test/xlsx.test.js)
src/main/vault/       북마크·비밀번호 보관함 (시험: test/vault.test.js)
  bookmarks.js        북마크 나무, 북마크 HTML 읽기·쓰기, 크롬 계열 Bookmarks 파일 읽기
  logins.js           로그인 목록, 비밀번호 CSV 읽기·쓰기
  store.js            ERP 사용자별 폴더, safeStorage(DPAPI) 암호화 파일, 보관함 비밀번호(scrypt)
  lock.js             잠금 규칙(휴대폰 + 시험용이면 PC 확인, 5분)
  reauth.js           ERP 휴대폰 본인인증 호출, Windows Hello(PowerShell → WinRT)
  browsers.js         설치된 크롬·엣지·웨일 북마크 파일 찾기
src/main/vault-ui.js  ☆·[북마크] 메뉴, 알림 줄(저장·채우기), 보관함 창
src/preload/          셸·보관함 창에만 붙는 통로. 일반 탭에는 로그인 폼 도우미(tab-preload.js, 격리된 공간에서 돌아 페이지가 못 봄)만
src/renderer/         탭 줄, 주소창, AI 옆 창, 보관함 창(vault.html)
```

웹 탭은 모두 `contextIsolation`, `sandbox`, `nodeIntegration: false`로 열려 웹 페이지가 PC 기능에 손대지 못합니다.

## 아직 비어 있는 것

- 실제 ERP 로그인 화면으로 Windows에서 끝까지 눌러 보는 시험(작업 환경에서는 ERP 주소 접속이 막혀 있음).
- 보관함의 Windows Hello 확인과 실제 휴대폰 본인인증(포트원) 창은 작업 환경(리눅스)에서 돌려 보지 못했습니다. Windows에서 확인이 필요합니다.
- 북마크·비밀번호는 PC마다 따로입니다(여러 PC 사이 동기화 없음).
- 빠진 것(설계안대로): 자동 업데이트, 코드 서명(유료 인증서 필요), 앱 아이콘(지금은 Electron 기본 아이콘), Mac 버전, 2·3순위 AI 기능, 방문 기록.
