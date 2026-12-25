# 맡기기 동작과 오류

<!-- scripts/build-agent-tools-doc.js가 만든 파일입니다. 손으로 고치지 말고 코드를 고친 뒤 스크립트를 다시 돌리세요. -->

AI는 한 번에 동작 하나를 JSON으로 고릅니다: `{"thought":"…","action":{"type":"click","id":3},"label":"…"}`

## 동작

| type | 하는 일 | 값(?는 없어도 됨) | 읽기만 |
| --- | --- | --- | --- |
| `click` | 번호의 단추·링크를 누른다 | `id` &lt;페이지> 목록의 번호 |  |
| `type` | 번호의 칸에 글을 넣는다(있던 글은 바뀐다) | `id` &lt;페이지> 목록의 번호, `text` 넣을 글, `enter?` true면 넣은 뒤 Enter |  |
| `select` | 번호의 고르기 칸에서 하나를 고른다 | `id` &lt;페이지> 목록의 번호, `option` 보기=[…]에 있는 글 그대로 |  |
| `enter` | 번호의 칸에서 Enter를 누른다 | `id` &lt;페이지> 목록의 번호 |  |
| `scroll` | 화면을 한 번 넘긴다 | `direction?` down 또는 up |  |
| `navigate` | 주소를 연다 | `url` https:// 주소 |  |
| `back` | 앞 화면으로 돌아간다 | 없음 |  |
| `wait` | 화면이 뜨기를 잠깐 기다린다 | 없음 |  |
| `read_tables` | 지금 화면의 표를 줄·칸 그대로 읽는다. 숫자를 맞춰 볼 때 쓴다 | `index?` 표 번호, 비우면 표 목록 | 예 |
| `tax_guide` | 세목별 신고 메뉴 경로·단계·기한 안내를 본다 | `tax` vat·jongso·corp·wonchun 등, 모르면 ? | 예 |
| `tax_due` | 양도·상속·증여 신고 기한을 날짜로 계산한다 | `tax` yangdo·sangsok·jeungyeo, `filing` 신고 유형, 모르면 ?를 넣어 목록 받기, `date` 사건일 YYYY-MM-DD | 예 |
| `done` | 일을 끝낸다 | `answer?` 찾은 내용이나 결과 |  |
| `ask` | 사람에게 묻고 답을 기다린다 | `question?` 물을 것 |  |

## 확인 절차

아래 표는 `agent.js`의 `assess`·`needsApproval`을 실제로 불러 만든 것입니다.

| 상황 | 기본(단계마다 확인) | 묻지 않고 판단해서 실행 |
| --- | --- | --- |
| 화면 넘기기 | 바로 함 | 바로 함 |
| 읽기 도구(표·신고 안내·기한) | 바로 함 | 바로 함 |
| 일반 웹에서 메뉴 단추 누르기 | 사람이 확인한 뒤 | 바로 함 |
| 일반 웹의 칸에 입력 | 사람이 확인한 뒤 | 바로 함 |
| ERP의 칸에 입력(저장 전) | 사람이 확인한 뒤 | 바로 함 |
| ERP의 단추 누르기 | 사람이 확인한 뒤 | 사람이 확인한 뒤 |
| 저장·삭제·이체·승인 단추 | 사람이 확인한 뒤 | 사람이 확인한 뒤 |
| 공유·초대·권한 변경·내보내기 단추 | 사람이 확인한 뒤 | 사람이 확인한 뒤 |
| 이미 넣은 값을 덮어쓰는 단추 | 사람이 확인한 뒤 | 사람이 확인한 뒤 |
| 마감된 화면에 입력 | 사람이 확인한 뒤 | 사람이 확인한 뒤 |
| 홈택스·위택스 신고서 제출·납부·서명 | AI가 하지 않음(사람이 직접) | AI가 하지 않음(사람이 직접) |
| 비밀번호·카드번호·주민번호 칸에 입력 | AI가 하지 않음(사람이 직접) | AI가 하지 않음(사람이 직접) |

## 오류

오류의 꼴: `{ ok: false, code, message, fix, retry, docs }`. AI는 `[코드] 무엇이. 고치는 법: …` 한 줄을 받고, 사람 화면에는 고치는 법을 뺀 문장만 보입니다.

| 코드 | 무엇이 | 고치는 법 | 다시 해도 되나 |
| --- | --- | --- | --- |
| <a id="no_json"></a>`no_json` | AI 답에서 다음 단계를 찾지 못했어요 | 설명 글 없이 ```json 블록 하나로만 답하세요. | 고쳐서 |
| <a id="bad_json"></a>`bad_json` | AI 답 형식이 올바르지 않아요 | 따옴표·쉼표·괄호를 확인해 JSON 하나로 다시 답하세요. 글 안의 큰따옴표는 \"로 쓰세요. | 고쳐서 |
| <a id="unknown_action"></a>`unknown_action` | AI가 모르는 동작을 골랐어요 | type은 click·type·select·enter·scroll·navigate·back·wait·read_tables·tax_guide·tax_due·done·ask 중 하나만 쓰세요. | 고쳐서 |
| <a id="no_ref"></a>`no_ref` | 누를 곳 번호가 없어요 | id에 &lt;페이지> 목록의 [번호]를 숫자로 넣으세요. 맞는 번호가 없으면 scroll이나 ask를 쓰세요. | 고쳐서 |
| <a id="missing_param"></a>`missing_param` | 동작에 필요한 값이 빠졌어요 | 빠진 값을 넣어 같은 동작을 다시 고르세요. | 고쳐서 |
| <a id="bad_url"></a>`bad_url` | 이동할 주소가 올바르지 않아요 | https://로 시작하는 전체 주소를 쓰세요. | 고쳐서 |
| <a id="not_web_url"></a>`not_web_url` | 웹 주소만 열 수 있어요 | https:// 주소만 쓰세요. 파일이나 스크립트 주소는 열지 않아요. | 아니요 |
| <a id="element_gone"></a>`element_gone` | 그 번호의 요소가 화면에서 사라졌어요 | 번호는 단계마다 새로 매겨져요. 새 목록에서 같은 이름의 번호를 다시 찾으세요. | 고쳐서 |
| <a id="element_disabled"></a>`element_disabled` | 누를 수 없는 상태예요 | 먼저 채워야 할 칸이나 골라야 할 것이 있는지 화면에서 확인하세요. | 고쳐서 |
| <a id="secret_field"></a>`secret_field` | 비밀 칸에는 입력하지 않아요 | 입력하지 말고 ask로 사용자에게 넘기세요. | 아니요 |
| <a id="not_select"></a>`not_select` | 고르기 칸이 아니에요 | 눌러서 여는 목록이면 click으로 열고, 다음 단계에서 보기를 누르세요. | 아니요 |
| <a id="option_not_found"></a>`option_not_found` | 그 보기를 찾지 못했어요 | 화면에 있는 보기의 글을 그대로 쓰세요. | 고쳐서 |
| <a id="option_ambiguous"></a>`option_ambiguous` | 비슷한 보기가 여러 개예요 | 적힌 보기 가운데 하나의 글을 전부 그대로 쓰세요. | 고쳐서 |
| <a id="no_history"></a>`no_history` | 뒤로 갈 페이지가 없어요 | navigate로 주소를 열거나 화면의 메뉴를 누르세요. | 아니요 |
| <a id="no_erp_tab"></a>`no_erp_tab` | ERP 탭이 없어요 | ERP에서 할 일이면 ask로 사용자에게 ERP를 열어 달라고 하세요. | 아니요 |
| <a id="tool_off"></a>`tool_off` | 이 도구는 지금 쓸 수 없어요 | 화면에서 직접 찾거나 ask로 사용자에게 알리세요. | 아니요 |
| <a id="login_needed"></a>`login_needed` | ERP에 로그인해야 쓸 수 있어요 | ask로 사용자에게 ERP 로그인을 부탁하세요. 대신 로그인하지 마세요. | 아니요 |
| <a id="no_tables"></a>`no_tables` | 이 화면에서 표를 찾지 못했어요 | 화면 글을 보고 일하세요. 화면 글에 없는 숫자는 지어내지 말고 ask로 물으세요. | 아니요 |
| <a id="bad_choice"></a>`bad_choice` | 쓸 수 없는 값이에요 | 적힌 값 가운데 하나를 그대로 쓰세요. | 고쳐서 |
| <a id="bad_date"></a>`bad_date` | 날짜가 올바르지 않아요 | YYYY-MM-DD로 쓰세요. 날짜를 모르면 짐작하지 말고 ask로 물으세요. | 고쳐서 |
| <a id="failed"></a>`failed` | 실행하지 못했어요 | 화면을 다시 보고 다른 방법을 고르세요. 같은 동작을 되풀이하지 마세요. | 아니요 |
