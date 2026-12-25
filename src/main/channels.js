'use strict';
// 셸 화면(탭 줄·주소창·AI 옆 창)이 main에 부르는 통로의 목록. 이름은 '묶음:하는 일'이다.
// 통로를 더하거나 빼면 여기도 고친다(test/channels.test.js가 main·preload와 견줌). 표는 docs/channels.md.
// how: ask(답을 받음) | tell(알리기만)
// effect: read 읽기만 | view 화면·창만 바뀜 | save 이 PC에 저장·설정 | erase 지우거나 로그아웃 | out 이 PC 밖(AI·회사 서버·인터넷)으로 나감
const RAW = {
  '탭과 주소창 (main.js)': `
tab:new tell view 새 탭
tab:activate tell view 탭 앞으로
tab:close tell view 탭 닫기
tab:reopen tell view 닫은 탭 다시 열기
tab:dragend tell view 탭을 창 밖으로 끌어 떼어 내기
tab:menu tell view 탭 오른쪽 단추 메뉴
nav:go tell view 주소나 검색어 열기
nav:back tell view 뒤로
nav:forward tell view 앞으로
nav:reload tell view 새로고침
nav:stop tell view 불러오기 멈춤
nav:retry tell view 연결 실패 화면에서 다시 시도
find:open tell view 찾기 줄 열기
find:query tell view 페이지에서 찾기
find:close tell view 찾기 줄 닫기
zoom:reset tell view 확대 100%로
sidebar:toggle tell view AI 옆 창 열고 닫기
split:toggle tell view 2분할 켜고 끄기
split:shrink tell save 2분할에서 ERP 접고 펴기
split:ratio tell save 2분할 너비
start-tabs:open tell view 시작 탭 열기
start-tabs:menu tell view 시작 탭 메뉴
erp:logout tell erase ERP 로그인 지우기(여러 사람 PC면 모두 지울지 물음)
clip:copy ask view 글을 클립보드에
file:show ask view 이 앱이 저장한 파일을 폴더에서 보기
pcsec:open tell view PC 보안 점검 창 열기`,
  'AI에게 묻기 (main.js)': `
ai:ask ask out 질문·요약·ERP 설명·비교·점검. askVia를 지남
ai:gate ask read AI를 쓸 수 있는지와 막힌 까닭
ai:notice-ack ask save 생성형 AI 사전 고지 확인
ai:recheck ask save 국외 처리 동의로 멈춘 회사 다시 확인
answer:excel ask save AI 답 속의 표를 엑셀로
tables:excel ask save 지금 탭의 표를 엑셀로
docs:read ask read 끌어다 놓은 파일을 이 PC에서 읽어 요약
docs:excel ask save 읽은 문서의 표를 엑셀로
docs:ai ask out 읽은 문서를 AI로 더 자세히. askVia를 지남`,
  'AI에게 맡기기 (main.js)': `
agent:start ask out 맡기기 시작. 단계마다 askVia를 지남
agent:decide ask out 확인 창의 실행·건너뛰기·멈추기와 답
agent:stop ask view 맡기기 멈추기
agent:undo ask view 마지막 단계 되돌리기
agent:auto ask view 묻지 않고 판단해서 실행 켜고 끄기
agent:show-tab tell view 맡긴 일이 도는 탭 보기`,
  '지난 작업과 지시함 (ipc/work.js)': `
tasks:list ask read 지난 작업 목록
tasks:get ask read 작업 하나
tasks:new ask save 새 작업
tasks:append ask save 작업에 질문·답 덧붙이기
tasks:rename ask save 작업 이름 바꾸기
tasks:remove ask erase 작업 지우기
tasks:set-project ask save 작업을 프로젝트에 넣기
tasks:project-add ask save 프로젝트 만들기
tasks:project-rename ask save 프로젝트 이름 바꾸기
tasks:project-del ask erase 프로젝트 지우기
routines:get ask read 지시함·세트·루틴 상태
routines:history-del ask erase 지난 지시 하나 지우기
routines:history-clear ask erase 지난 지시 모두 지우기
routines:block-save ask save 마디 저장
routines:block-del ask erase 마디 지우기
routines:set-save ask save 세트 저장
routines:set-enable ask save 루틴 켜고 끄기
routines:set-del ask erase 세트 지우기
routines:run ask out 세트를 지금 돌리기`,
  '세무 안내 (ipc/tax.js)': `
guide:list ask read 신고 안내 목록과 지금 탭에 맞는 세목
guide:get ask read 세목 하나의 신고 안내
guide:open tell view 홈택스나 위택스 첫 화면 열기
asset:menu ask read 양도·상속·증여 세목과 신고 유형
asset:view ask read 신고 유형 하나의 경로·단계·첨부
asset:due ask read 사건일로 신고 기한 계산
asset:goal ask read 그 신고 화면까지 가는 맡기기 글
fund:menu ask read 투자·운용 메뉴(그 업종 회사만)
fund:open ask view ERP 탭에서 투자·운용 화면 열기
help:list ask read 홈택스 절차 도움말 목록
help:get ask read 홈택스 절차 도움말 하나`,
  '로그인 상태 보호와 ChatGPT 구독 (ipc/guard.js)': `
guard:get ask read 보호 설정과 지금 상태
guard:save ask save 역할별 보호 설정 저장
guard:reset ask save 보호 설정 처음 값으로
guard:start-fresh ask save 켤 때 앞 사람 로그인 지우기 설정
guard:shared ask save 여러 사람이 쓰는 PC 설정
guard:lock ask view 화면 잠그기
guard:unlock ask view 잠금 풀기(잠긴 동안에도 받음)
guard:logout-all ask erase 모두 로그아웃
guard:clear-web ask erase 일반 탭 로그인 지우기
chatgpt:state ask read ChatGPT 구독 연결 상태(기본은 숨김)
chatgpt:connect ask out ChatGPT 구독 연결
chatgpt:cancel ask view 연결 그만두기
chatgpt:disconnect ask erase 연결 끊기
chatgpt:models ask out 쓸 수 있는 모델
chatgpt:model ask save 모델 고르기
chatgpt:use ask save ChatGPT 구독으로 물을지
chatgpt:welcomed ask save 첫 안내를 봤음
chatgpt:usage tell view ChatGPT 사용량 화면을 기본 브라우저로`,
  '모듈·ERP 연결·AI 키 (main.js)': `
modules:get ask read 모듈 켜짐 상태
modules:set ask save 모듈 켜고 끄기(ERP는 다시 시작)
profile:confirm ask save 이 PC 사용자 본인 확인
profile:close ask view 이 PC 사용자 닫기
conn:get ask read 등록한 ERP 연결
conn:test ask out ERP와 DB 주소가 닿는지 시험(자료는 읽지 않음)
conn:save ask save ERP 연결 저장
conn:activate ask save 쓸 ERP 연결 바꾸기
conn:remove ask erase ERP 연결 지우기
conn:open-site tell view 설치 안내 사이트 열기
bundle:pick ask read 설치 묶음 고르고 검사
bundle:unpack ask save 설치 묶음 풀기
bundle:deploy ask out 회사 Vercel에 올리기
bundle:sql ask out 회사 Supabase에 설치 SQL 돌리기
aikeys:get ask read 내 AI 설정(키는 끝 4자리만)
aikeys:test ask out 키 시험과 모델 목록
aikeys:set ask save 키 저장
aikeys:model ask save 모델 고르기
aikeys:use ask save 쓸 AI 회사 고르기
aikeys:clear ask erase 키 지우기`,
  '장부 금고 (main.js)': `
safe:state ask read 금고 상태
safe:create ask save 금고 만들기(복구 문구를 한 번 보임)
safe:confirm ask save 복구 문구를 적었는지 확인
safe:unlock ask save 복구 문구로 열기
safe:backup ask out 회사 DB의 장부 기록을 받아 암호화 저장
safe:anchor ask save 공개 타임스탬프 켜고 끄기
safe:staffcopies ask out 직원 PC 사본 켜고 끄기
safe:copysync ask out 직원 PC 사본 맞추기
safe:open-folder tell view 금고 폴더 열기
safe:open-copy-folder tell view 직원 PC 사본 폴더 열기`,
  '북마크와 보관함 (vault-ui.js)': `
bm:toggle ask save 이 페이지 북마크 넣고 빼기
bm:menu ask view 북마크 메뉴
bm:bar-open ask view 북마크 줄에서 열기
bm:bar-folder ask view 북마크 폴더 펼치기
bm:bar-import ask view 북마크 가져오기
vault:quick ask view 보관함 빠른 메뉴
vault:open ask view 보관함 창 열기
bar:action ask save 저장할지 묻는 줄의 답`,
};

const CHANNELS = Object.freeze(Object.entries(RAW).flatMap(([group, text]) => text.trim().split('\n').map((line) => {
  const [name, how, effect, ...rest] = line.split(' ');
  return Object.freeze({ name, how, effect, summary: rest.join(' '), group });
})));

const EFFECTS = Object.freeze({ read: '읽기만', view: '화면·창만', save: '이 PC에 저장', erase: '지움·로그아웃', out: '이 PC 밖으로' });

function toMarkdown() {
  const out = ['# 셸 통로', '', '<!-- scripts/build-agent-tools-doc.js가 src/main/channels.js에서 만든 파일입니다. 손으로 고치지 마세요. -->', '', '셸 화면이 main에 부르는 통로입니다. 셸 화면이 아닌 곳에서 온 요청은 거절하고, 화면이 잠긴 동안에는 `guard:*`만 받습니다. 보관함 창(`v:*`), ERP 탭(`erpoff:*`), PC 보안 점검 창(`pcsec:*`)의 통로는 각 파일에 있고 이 표에는 없습니다.'];
  for (const group of Object.keys(RAW)) {
    out.push('', `## ${group}`, '', '| 통로 | 하는 일 | 미치는 곳 | 답 |', '| --- | --- | --- | --- |');
    for (const c of CHANNELS.filter((x) => x.group === group)) out.push(`| \`${c.name}\` | ${c.summary} | ${EFFECTS[c.effect]} | ${c.how === 'ask' ? '받음' : '없음'} |`);
  }
  return `${out.join('\n')}\n`;
}

module.exports = { CHANNELS, EFFECTS, toMarkdown };
