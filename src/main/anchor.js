'use strict';
// 장부 금고 3층: 사슬 끝 지문을 비트코인 공개 타임스탬프(OpenTimestamps)에 고정 (2026-12-18 사용자 결정 '고정 켜기')
// 하루 한 번(사슬 끝이 바뀌었을 때만), 사슬마다 작은 글 파일 하나(사슬 id·마지막 번호·끝 지문)를 만들고
// 그 파일의 sha256(32바이트)만 공개 달력 서버 두 곳에 보낸다. 장부 내용·회사 이름·개인정보는 나가지 않는다.
// 서버가 돌려준 증명 조각을 표준 .ots 파일로 금고 폴더 anchors\에 둔다. 몇 시간 뒤 비트코인 블록에 묶이면
// 누구나 표준 도구(ots verify)로 "이 날 이 사슬 끝은 이랬다"를 확인할 수 있다.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// 공개 달력 서버(OpenTimestamps 표준). 여기만 보낸다
const CALENDARS = ['https://a.pool.opentimestamps.org', 'https://b.pool.opentimestamps.org'];
// 표준 .ots 파일 머리(Detached timestamp file) + 판 1 + 파일 지문 방식 sha256(0x08)
const MAGIC = Buffer.concat([Buffer.from([0x00]), Buffer.from('OpenTimestamps', 'ascii'), Buffer.from([0x00, 0x00]), Buffer.from('Proof', 'ascii'), Buffer.from([0x00, 0xbf, 0x89, 0xe2, 0xe8, 0x84, 0xe8, 0x92, 0x94])]);
const MAX_REPLY = 16 * 1024;

const dayOf = (ms) => new Date(ms + 9 * 3600 * 1000).toISOString().slice(0, 10); // 한국 날짜

function anchorText({ chain, seq, head, at }) {
  return `ERP 장부 금고 사슬 끝 지문 고정\nchain ${chain}\nseq ${seq}\nhead ${head}\nat ${at}\n`;
}
function otsFile(digest, timestampBytes) {
  return Buffer.concat([MAGIC, Buffer.from([0x01, 0x08]), digest, timestampBytes]);
}

async function submit(digest, { fetchImpl = fetch, calendars = CALENDARS, timeoutMs = 20000 } = {}) {
  const out = [];
  for (const base of calendars) {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const r = await fetchImpl(`${base}/digest`, {
        method: 'POST',
        headers: { Accept: 'application/vnd.opentimestamps.v1', 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'erp-ai-browser' },
        body: digest,
        signal: ac.signal,
      });
      if (!r.ok) {
        out.push({ calendar: base, ok: false, message: `${r.status}` });
        continue;
      }
      const buf = Buffer.from(await r.arrayBuffer());
      if (!buf.length || buf.length > MAX_REPLY) out.push({ calendar: base, ok: false, message: '답 크기가 이상해요' });
      else out.push({ calendar: base, ok: true, bytes: buf });
    } catch (err) {
      out.push({ calendar: base, ok: false, message: err.name === 'AbortError' ? '시간 초과' : String(err.message || err) });
    } finally {
      clearTimeout(t);
    }
  }
  return out;
}

// 사슬마다: 오늘 이미 같은 끝을 고정했으면 건너뜀. 하나라도 달력 서버가 받으면 성공
async function anchorChains({ safe, chains, fetchImpl = fetch, now = Date.now(), fsImpl = fs }) {
  const day = dayOf(now);
  const results = [];
  for (const chain of chains) {
    const t = safe.tail(chain);
    if (!t.lastSeq) continue;
    const dir = path.join(safe.dir, 'anchors', chain);
    fsImpl.mkdirSync(dir, { recursive: true });
    const name = `${day}-${t.lastSeq}`;
    if (fsImpl.readdirSync(dir).some((f) => f.startsWith(`${day}-`) && f.endsWith('.ots'))) {
      results.push({ chain, skipped: true });
      continue;
    }
    const text = anchorText({ chain, seq: t.lastSeq, head: t.head, at: new Date(now).toISOString() });
    const digest = crypto.createHash('sha256').update(text, 'utf8').digest();
    const sent = await submit(digest, { fetchImpl });
    const good = sent.filter((s) => s.ok);
    if (!good.length) {
      results.push({ chain, ok: false, message: sent.map((s) => `${new URL(s.calendar).host}: ${s.message}`).join(', ') });
      continue;
    }
    fsImpl.writeFileSync(path.join(dir, `${name}.txt`), text);
    good.forEach((g, i) => fsImpl.writeFileSync(path.join(dir, `${name}.txt${i ? `.${i + 1}` : ''}.ots`), otsFile(digest, g.bytes)));
    results.push({ chain, ok: true, seq: t.lastSeq, calendars: good.length, digest: digest.toString('hex') });
  }
  return { ok: results.every((r) => r.ok !== false), at: now, results };
}

module.exports = { CALENDARS, MAGIC, anchorText, otsFile, submit, anchorChains, dayOf };
