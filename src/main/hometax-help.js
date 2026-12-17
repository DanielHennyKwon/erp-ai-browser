'use strict';
// 세무 실무 모듈(1.0): 홈택스 세목별 신고 절차 도움말.
// - 자료는 hometax-help-data.json(scripts/build-hometax-help.js로 정리본에서 만듦). 이 PC 안에서 보여 줄 뿐 AI로 보내지 않는다.
// - 원자료의 '확인 필요' 표시는 그대로 남겨 둔다(만들 때 개수를 맞춰 봄).
// - 로그인·신고서 제출·납부·이체·전자서명은 자동으로 하지 않는다. 도움말은 안내만 한다.

const DATA = require('./hometax-help-data.json');

const SAFETY = '**안내만 해요.** 홈택스 로그인·신고서 제출·세금 납부·이체·전자서명은 브라우저와 AI가 하지 않으니 화면에서 직접 해 주세요. 세법 판단이 필요한 내용은 세무 전문가와 확인해 주세요.';
const TAX_IDS = ['yangdo', 'sangsok', 'jeungyeo', 'vat', 'income', 'corp'];

function list() {
  return DATA.items.map((it) => ({ id: it.id, name: it.name, checks: it.checks, tax: TAX_IDS.includes(it.id) }));
}

function get(id) {
  const it = DATA.items.find((x) => x.id === id);
  if (!it) return null;
  const markdown = `${SAFETY}\n\n${it.markdown}\n\n### 표기\n${DATA.legend}\n\n출처: ${DATA.source}`;
  return { id: it.id, name: it.name, markdown, checks: it.checks };
}

module.exports = { SOURCE: DATA.source, SAFETY, TAX_IDS, list, get, DATA };
