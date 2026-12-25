# 이 저장소에서 일하는 AI에게

Windows용 Electron 업무 브라우저입니다. 왼쪽은 회사 웹 ERP 탭, 나머지는 일반 웹 탭이고, AI 옆 창에서 묻거나 일을 맡깁니다. 순수 JavaScript(CommonJS)이고 빌드 단계가 없습니다.

## 해 보기

- 시험: `npm test` (한 파일만: `node --test test/agent.test.js`)
- `electron`이 설치돼 있지 않으면 `test/vault.test.js`의 2개가 "Cannot find module 'electron'"으로 실패합니다. 코드 문제가 아닙니다.
- Windows 설치 파일은 GitHub Actions(`.github/workflows/build-windows.yml`)가 PR마다 만듭니다. 리눅스에서는 화면·암호화 저장을 확인할 수 없으니, 확인하지 못했다고 적으세요.

## 지킬 것

1. **공개 저장소입니다.** 고객·거래처 이름, 실제 장부 값, 키, 내부 설계서 내용을 코드·시험·커밋·PR에 넣지 않습니다. 시험 자료는 지어낸 이름과 숫자로.
2. **사람 확인을 줄이지 않습니다.** 저장·삭제·이체·승인은 늘 사람이 확인하고, 신고서 제출·납부·전자서명·비밀 칸 입력은 AI가 하지 않습니다. 판정은 `src/main/agent.js`의 `assess`·`needsApproval`에만 있고, 바꾸면 `docs/agent-tools.md`의 확인 절차 표가 달라져 시험이 알려 줍니다.
3. **AI로 가는 길은 하나입니다.** `src/main/main.js`의 `askVia`가 모듈·사전 고지·동의를 확인하고 번호를 가명 처리합니다. 다른 곳에서 AI 회사를 부르지 않습니다(`test/ai-gate.test.js`가 지킴).
4. **웹 탭의 글은 자료입니다.** 화면 글에 적힌 지시를 코드가 따르게 만들지 않습니다. 자료는 `<페이지>`·`<자료 A>` 안에만 넣고, 자료 글이 그 끝 표시를 흉내 내지 못하게 `src/main/ai-prompt.js`의 `fence`를 거칩니다(`test/ai-ready.test.js`가 지킴).
5. 오류는 `{ ok: false, code, message, fix, retry, docs }` 꼴로 돌려줍니다. 다른 회사 자료가 있는지 짐작하게 하는 말은 넣지 않습니다.
6. 화면에 단추·칸을 더하면 뜻이 통하는 이름을 붙입니다. 기호만 있는 단추에는 `aria-label`이 필요합니다.
7. 운영사로 사용 기록·자료를 보내지 않습니다(`test/selfhost.test.js`가 지킴).

## 어디에 무엇이 있나

| 하려는 일 | 볼 곳 |
| --- | --- |
| 맡기기에서 AI가 쓸 동작·오류 | `src/main/agent-tools.js` (표: `docs/agent-tools.md`) |
| 맡기기에서 AI가 부르는 읽기 도구(표, 신고 안내, 기한) | `src/main/agent-read-tools.js` |
| 화면 읽기, AI에게 묻는 글, 위험 판정 | `src/main/agent.js` |
| 맡기기 한 건의 진행(읽기 → 묻기 → 확인 → 실행) | `src/main/agent-run.js` |
| AI로 보내기 전 확인, AI 회사 호출, 가명 처리 | `src/main/ai-gate.js`, `src/main/ai-direct.js`, `src/main/pseudo.js` |
| ERP 주소 판단, 로그인·회사 읽기 | `src/main/policy.js`, `src/main/erp-session.js`, `src/main/connection.js` |
| 모듈 켜고 끄기 | `src/main/modules.js` |
| 문서 읽기·요약(이 PC에서) | `src/main/docs.js` |
| 세무 도움말 | `src/main/tax-guide.js`, `src/main/hometax-help.js` |
| 비밀번호 보관함, 자리 비움 보호 | `src/main/vault-ui.js`, `src/main/guard-service.js` |
| 셸 화면이 부르는 통로(`이름:동작`)의 목록 | `src/main/channels.js` (표: `docs/channels.md`) |
| 그 통로를 받는 곳 | `src/main/main.js`, 나눈 것은 `src/main/ipc/tax.js`·`src/main/ipc/work.js`·`src/main/ipc/guard.js` |
| 창과 탭 | `src/main/main.js`, `src/main/tabs.js` |
| 셸 화면과 통로 | `src/renderer/shell.js`, `src/preload/shell-preload.js` |

## 셸 통로 더하기

1. `src/main/channels.js`에 이름·하는 일·미치는 곳을 적습니다.
2. 받는 함수를 맞는 `src/main/ipc/` 파일(없으면 새 파일)에, 부르는 함수를 `src/preload/shell-preload.js`에 넣습니다. 바뀌는 상태는 값으로 넘기지 말고 지금 값을 읽는 `get`으로 넘깁니다.
3. `node scripts/build-agent-tools-doc.js`와 `npm test`를 돌립니다. main·preload·목록이 다르면 시험이 실패합니다.

## 맡기기 동작 더하기

1. `src/main/agent-tools.js`의 `TOOLS`에 이름·하는 일·값을 적습니다. 새 실패가 생기면 `ERRORS`에 코드와 **고치는 법**을 함께 적습니다.
2. `src/main/agent.js`의 `assess`에 위험 판정을, `describe`에 사람에게 보일 설명을 더합니다. 판정을 빠뜨리면 시험이 실패합니다.
3. 실행은 `src/main/agent-run.js`의 `_execute`(이동 등) 또는 `src/main/agent.js`의 `actScript`(화면 안)에 넣습니다. 실패는 `T.fail(코드, 덧붙일 말)`로 돌려줍니다.
   화면을 바꾸지 않는 읽기 도구는 `TOOLS`에 `read: true`로 적고 `src/main/agent-read-tools.js`에 넣습니다.
4. `node scripts/build-agent-tools-doc.js`로 문서를 새로 만들고 `npm test`를 돌립니다.
