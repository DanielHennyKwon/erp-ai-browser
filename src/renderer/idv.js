'use strict';
// 포트원 V2 본인인증 창. ERP 가입 화면과 같은 값으로 부른다(KG이니시스 통합인증 bypass 포함).
(async () => {
  const q = new URLSearchParams(location.search);
  const msg = document.getElementById('msg');
  try {
    if (!window.PortOne) throw new Error('본인인증 창을 불러오지 못했어요');
    const res = await window.PortOne.requestIdentityVerification({
      storeId: q.get('storeId'),
      identityVerificationId: q.get('id'),
      channelKey: q.get('channelKey'),
      bypass: { inicisUnified: { flgFixedUser: 'N', FRGNDInfo: 'N' } },
    });
    if (res && res.code) throw new Error(res.message || '본인인증을 마치지 못했어요');
    msg.textContent = '확인 중이에요…';
    window.idvApi.done(true);
  } catch (e) {
    msg.textContent = e.message || String(e);
    window.idvApi.done(false, e.message || String(e));
  }
})();
