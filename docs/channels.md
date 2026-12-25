# 셸 통로

<!-- scripts/build-agent-tools-doc.js가 src/main/channels.js에서 만든 파일입니다. 손으로 고치지 마세요. -->

셸 화면이 main에 부르는 통로입니다. 셸 화면이 아닌 곳에서 온 요청은 거절하고, 화면이 잠긴 동안에는 `guard:*`만 받습니다. 보관함 창(`v:*`), ERP 탭(`erpoff:*`), PC 보안 점검 창(`pcsec:*`)의 통로는 각 파일에 있고 이 표에는 없습니다.

## 탭과 주소창 (main.js)

| 통로 | 하는 일 | 미치는 곳 | 답 |
| --- | --- | --- | --- |
| `tab:new` | 새 탭 | 화면·창만 | 없음 |
| `tab:activate` | 탭 앞으로 | 화면·창만 | 없음 |
| `tab:close` | 탭 닫기 | 화면·창만 | 없음 |
| `tab:reopen` | 닫은 탭 다시 열기 | 화면·창만 | 없음 |
| `tab:dragend` | 탭을 창 밖으로 끌어 떼어 내기 | 화면·창만 | 없음 |
| `tab:menu` | 탭 오른쪽 단추 메뉴 | 화면·창만 | 없음 |
| `nav:go` | 주소나 검색어 열기 | 화면·창만 | 없음 |
| `nav:back` | 뒤로 | 화면·창만 | 없음 |
| `nav:forward` | 앞으로 | 화면·창만 | 없음 |
| `nav:reload` | 새로고침 | 화면·창만 | 없음 |
| `nav:stop` | 불러오기 멈춤 | 화면·창만 | 없음 |
| `nav:retry` | 연결 실패 화면에서 다시 시도 | 화면·창만 | 없음 |
| `find:open` | 찾기 줄 열기 | 화면·창만 | 없음 |
| `find:query` | 페이지에서 찾기 | 화면·창만 | 없음 |
| `find:close` | 찾기 줄 닫기 | 화면·창만 | 없음 |
| `zoom:reset` | 확대 100%로 | 화면·창만 | 없음 |
| `sidebar:toggle` | AI 옆 창 열고 닫기 | 화면·창만 | 없음 |
| `split:toggle` | 2분할 켜고 끄기 | 화면·창만 | 없음 |
| `split:shrink` | 2분할에서 ERP 접고 펴기 | 이 PC에 저장 | 없음 |
| `split:ratio` | 2분할 너비 | 이 PC에 저장 | 없음 |
| `start-tabs:open` | 시작 탭 열기 | 화면·창만 | 없음 |
| `start-tabs:menu` | 시작 탭 메뉴 | 화면·창만 | 없음 |
| `erp:logout` | ERP 로그인 지우기(여러 사람 PC면 모두 지울지 물음) | 지움·로그아웃 | 없음 |
| `clip:copy` | 글을 클립보드에 | 화면·창만 | 받음 |
| `file:show` | 이 앱이 저장한 파일을 폴더에서 보기 | 화면·창만 | 받음 |
| `pcsec:open` | PC 보안 점검 창 열기 | 화면·창만 | 없음 |

## AI에게 묻기 (main.js)

| 통로 | 하는 일 | 미치는 곳 | 답 |
| --- | --- | --- | --- |
| `ai:ask` | 질문·요약·ERP 설명·비교·점검. askVia를 지남 | 이 PC 밖으로 | 받음 |
| `ai:gate` | AI를 쓸 수 있는지와 막힌 까닭 | 읽기만 | 받음 |
| `ai:notice-ack` | 생성형 AI 사전 고지 확인 | 이 PC에 저장 | 받음 |
| `ai:recheck` | 국외 처리 동의로 멈춘 회사 다시 확인 | 이 PC에 저장 | 받음 |
| `answer:excel` | AI 답 속의 표를 엑셀로 | 이 PC에 저장 | 받음 |
| `tables:excel` | 지금 탭의 표를 엑셀로 | 이 PC에 저장 | 받음 |
| `docs:read` | 끌어다 놓은 파일을 이 PC에서 읽어 요약 | 읽기만 | 받음 |
| `docs:excel` | 읽은 문서의 표를 엑셀로 | 이 PC에 저장 | 받음 |
| `docs:ai` | 읽은 문서를 AI로 더 자세히. askVia를 지남 | 이 PC 밖으로 | 받음 |

## AI에게 맡기기 (main.js)

| 통로 | 하는 일 | 미치는 곳 | 답 |
| --- | --- | --- | --- |
| `agent:start` | 맡기기 시작. 단계마다 askVia를 지남 | 이 PC 밖으로 | 받음 |
| `agent:decide` | 확인 창의 실행·건너뛰기·멈추기와 답 | 이 PC 밖으로 | 받음 |
| `agent:stop` | 맡기기 멈추기 | 화면·창만 | 받음 |
| `agent:undo` | 마지막 단계 되돌리기 | 화면·창만 | 받음 |
| `agent:auto` | 묻지 않고 판단해서 실행 켜고 끄기 | 화면·창만 | 받음 |
| `agent:show-tab` | 맡긴 일이 도는 탭 보기 | 화면·창만 | 없음 |

## 지난 작업과 지시함 (ipc/work.js)

| 통로 | 하는 일 | 미치는 곳 | 답 |
| --- | --- | --- | --- |
| `tasks:list` | 지난 작업 목록 | 읽기만 | 받음 |
| `tasks:get` | 작업 하나 | 읽기만 | 받음 |
| `tasks:new` | 새 작업 | 이 PC에 저장 | 받음 |
| `tasks:append` | 작업에 질문·답 덧붙이기 | 이 PC에 저장 | 받음 |
| `tasks:rename` | 작업 이름 바꾸기 | 이 PC에 저장 | 받음 |
| `tasks:remove` | 작업 지우기 | 지움·로그아웃 | 받음 |
| `tasks:set-project` | 작업을 프로젝트에 넣기 | 이 PC에 저장 | 받음 |
| `tasks:project-add` | 프로젝트 만들기 | 이 PC에 저장 | 받음 |
| `tasks:project-rename` | 프로젝트 이름 바꾸기 | 이 PC에 저장 | 받음 |
| `tasks:project-del` | 프로젝트 지우기 | 지움·로그아웃 | 받음 |
| `routines:get` | 지시함·세트·루틴 상태 | 읽기만 | 받음 |
| `routines:history-del` | 지난 지시 하나 지우기 | 지움·로그아웃 | 받음 |
| `routines:history-clear` | 지난 지시 모두 지우기 | 지움·로그아웃 | 받음 |
| `routines:block-save` | 마디 저장 | 이 PC에 저장 | 받음 |
| `routines:block-del` | 마디 지우기 | 지움·로그아웃 | 받음 |
| `routines:set-save` | 세트 저장 | 이 PC에 저장 | 받음 |
| `routines:set-enable` | 루틴 켜고 끄기 | 이 PC에 저장 | 받음 |
| `routines:set-del` | 세트 지우기 | 지움·로그아웃 | 받음 |
| `routines:run` | 세트를 지금 돌리기 | 이 PC 밖으로 | 받음 |

## 세무 안내 (ipc/tax.js)

| 통로 | 하는 일 | 미치는 곳 | 답 |
| --- | --- | --- | --- |
| `guide:list` | 신고 안내 목록과 지금 탭에 맞는 세목 | 읽기만 | 받음 |
| `guide:get` | 세목 하나의 신고 안내 | 읽기만 | 받음 |
| `guide:open` | 홈택스나 위택스 첫 화면 열기 | 화면·창만 | 없음 |
| `asset:menu` | 양도·상속·증여 세목과 신고 유형 | 읽기만 | 받음 |
| `asset:view` | 신고 유형 하나의 경로·단계·첨부 | 읽기만 | 받음 |
| `asset:due` | 사건일로 신고 기한 계산 | 읽기만 | 받음 |
| `asset:goal` | 그 신고 화면까지 가는 맡기기 글 | 읽기만 | 받음 |
| `fund:menu` | 투자·운용 메뉴(그 업종 회사만) | 읽기만 | 받음 |
| `fund:open` | ERP 탭에서 투자·운용 화면 열기 | 화면·창만 | 받음 |
| `help:list` | 홈택스 절차 도움말 목록 | 읽기만 | 받음 |
| `help:get` | 홈택스 절차 도움말 하나 | 읽기만 | 받음 |

## 로그인 상태 보호와 ChatGPT 구독 (ipc/guard.js)

| 통로 | 하는 일 | 미치는 곳 | 답 |
| --- | --- | --- | --- |
| `guard:get` | 보호 설정과 지금 상태 | 읽기만 | 받음 |
| `guard:save` | 역할별 보호 설정 저장 | 이 PC에 저장 | 받음 |
| `guard:reset` | 보호 설정 처음 값으로 | 이 PC에 저장 | 받음 |
| `guard:start-fresh` | 켤 때 앞 사람 로그인 지우기 설정 | 이 PC에 저장 | 받음 |
| `guard:shared` | 여러 사람이 쓰는 PC 설정 | 이 PC에 저장 | 받음 |
| `guard:lock` | 화면 잠그기 | 화면·창만 | 받음 |
| `guard:unlock` | 잠금 풀기(잠긴 동안에도 받음) | 화면·창만 | 받음 |
| `guard:logout-all` | 모두 로그아웃 | 지움·로그아웃 | 받음 |
| `guard:clear-web` | 일반 탭 로그인 지우기 | 지움·로그아웃 | 받음 |
| `chatgpt:state` | ChatGPT 구독 연결 상태(기본은 숨김) | 읽기만 | 받음 |
| `chatgpt:connect` | ChatGPT 구독 연결 | 이 PC 밖으로 | 받음 |
| `chatgpt:cancel` | 연결 그만두기 | 화면·창만 | 받음 |
| `chatgpt:disconnect` | 연결 끊기 | 지움·로그아웃 | 받음 |
| `chatgpt:models` | 쓸 수 있는 모델 | 이 PC 밖으로 | 받음 |
| `chatgpt:model` | 모델 고르기 | 이 PC에 저장 | 받음 |
| `chatgpt:use` | ChatGPT 구독으로 물을지 | 이 PC에 저장 | 받음 |
| `chatgpt:welcomed` | 첫 안내를 봤음 | 이 PC에 저장 | 받음 |
| `chatgpt:usage` | ChatGPT 사용량 화면을 기본 브라우저로 | 화면·창만 | 없음 |

## 모듈·ERP 연결·AI 키 (main.js)

| 통로 | 하는 일 | 미치는 곳 | 답 |
| --- | --- | --- | --- |
| `modules:get` | 모듈 켜짐 상태 | 읽기만 | 받음 |
| `modules:set` | 모듈 켜고 끄기(ERP는 다시 시작) | 이 PC에 저장 | 받음 |
| `profile:confirm` | 이 PC 사용자 본인 확인 | 이 PC에 저장 | 받음 |
| `profile:close` | 이 PC 사용자 닫기 | 화면·창만 | 받음 |
| `conn:get` | 등록한 ERP 연결 | 읽기만 | 받음 |
| `conn:test` | ERP와 DB 주소가 닿는지 시험(자료는 읽지 않음) | 이 PC 밖으로 | 받음 |
| `conn:save` | ERP 연결 저장 | 이 PC에 저장 | 받음 |
| `conn:activate` | 쓸 ERP 연결 바꾸기 | 이 PC에 저장 | 받음 |
| `conn:remove` | ERP 연결 지우기 | 지움·로그아웃 | 받음 |
| `conn:open-site` | 설치 안내 사이트 열기 | 화면·창만 | 없음 |
| `bundle:pick` | 설치 묶음 고르고 검사 | 읽기만 | 받음 |
| `bundle:unpack` | 설치 묶음 풀기 | 이 PC에 저장 | 받음 |
| `bundle:deploy` | 회사 Vercel에 올리기 | 이 PC 밖으로 | 받음 |
| `bundle:sql` | 회사 Supabase에 설치 SQL 돌리기 | 이 PC 밖으로 | 받음 |
| `aikeys:get` | 내 AI 설정(키는 끝 4자리만) | 읽기만 | 받음 |
| `aikeys:test` | 키 시험과 모델 목록 | 이 PC 밖으로 | 받음 |
| `aikeys:set` | 키 저장 | 이 PC에 저장 | 받음 |
| `aikeys:model` | 모델 고르기 | 이 PC에 저장 | 받음 |
| `aikeys:use` | 쓸 AI 회사 고르기 | 이 PC에 저장 | 받음 |
| `aikeys:clear` | 키 지우기 | 지움·로그아웃 | 받음 |

## 장부 금고 (main.js)

| 통로 | 하는 일 | 미치는 곳 | 답 |
| --- | --- | --- | --- |
| `safe:state` | 금고 상태 | 읽기만 | 받음 |
| `safe:create` | 금고 만들기(복구 문구를 한 번 보임) | 이 PC에 저장 | 받음 |
| `safe:confirm` | 복구 문구를 적었는지 확인 | 이 PC에 저장 | 받음 |
| `safe:unlock` | 복구 문구로 열기 | 이 PC에 저장 | 받음 |
| `safe:backup` | 회사 DB의 장부 기록을 받아 암호화 저장 | 이 PC 밖으로 | 받음 |
| `safe:anchor` | 공개 타임스탬프 켜고 끄기 | 이 PC에 저장 | 받음 |
| `safe:staffcopies` | 직원 PC 사본 켜고 끄기 | 이 PC 밖으로 | 받음 |
| `safe:copysync` | 직원 PC 사본 맞추기 | 이 PC 밖으로 | 받음 |
| `safe:open-folder` | 금고 폴더 열기 | 화면·창만 | 없음 |
| `safe:open-copy-folder` | 직원 PC 사본 폴더 열기 | 화면·창만 | 없음 |

## 북마크와 보관함 (vault-ui.js)

| 통로 | 하는 일 | 미치는 곳 | 답 |
| --- | --- | --- | --- |
| `bm:toggle` | 이 페이지 북마크 넣고 빼기 | 이 PC에 저장 | 받음 |
| `bm:menu` | 북마크 메뉴 | 화면·창만 | 받음 |
| `bm:bar-open` | 북마크 줄에서 열기 | 화면·창만 | 받음 |
| `bm:bar-folder` | 북마크 폴더 펼치기 | 화면·창만 | 받음 |
| `bm:bar-import` | 북마크 가져오기 | 화면·창만 | 받음 |
| `vault:quick` | 보관함 빠른 메뉴 | 화면·창만 | 받음 |
| `vault:open` | 보관함 창 열기 | 화면·창만 | 받음 |
| `bar:action` | 저장할지 묻는 줄의 답 | 이 PC에 저장 | 받음 |
