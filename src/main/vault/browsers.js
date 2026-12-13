'use strict';
// 이 PC에 설치된 크롬 계열 브라우저(크롬·엣지·웨일)의 북마크 파일 찾기.
// 북마크 파일(Bookmarks)은 암호화되지 않은 JSON이라 그대로 읽는다. 비밀번호 저장소(Login Data)는 열지 않는다.

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

function roots({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return [
      { browser: 'chrome', name: '크롬', dir: path.join(local, 'Google', 'Chrome', 'User Data') },
      { browser: 'edge', name: '엣지', dir: path.join(local, 'Microsoft', 'Edge', 'User Data') },
      { browser: 'whale', name: '웨일', dir: path.join(local, 'Naver', 'Naver Whale', 'User Data') },
    ];
  }
  if (platform === 'darwin') {
    const s = path.join(home, 'Library', 'Application Support');
    return [
      { browser: 'chrome', name: '크롬', dir: path.join(s, 'Google', 'Chrome') },
      { browser: 'edge', name: '엣지', dir: path.join(s, 'Microsoft Edge') },
      { browser: 'whale', name: '웨일', dir: path.join(s, 'Naver', 'Whale') },
    ];
  }
  const c = env.XDG_CONFIG_HOME || path.join(home, '.config');
  return [
    { browser: 'chrome', name: '크롬', dir: path.join(c, 'google-chrome') },
    { browser: 'edge', name: '엣지', dir: path.join(c, 'microsoft-edge') },
    { browser: 'whale', name: '웨일', dir: path.join(c, 'naver-whale') },
  ];
}

// [{ id, label, file }]  id는 화면에서 고를 때 쓰는 이름(경로를 화면에 넘기지 않으려고)
function findBrowserProfiles(opts = {}) {
  const out = [];
  for (const r of roots(opts)) {
    let names = {};
    try {
      const ls = JSON.parse(fs.readFileSync(path.join(r.dir, 'Local State'), 'utf8'));
      names = (ls && ls.profile && ls.profile.info_cache) || {};
    } catch {
      /* Local State가 없어도 Default는 찾아본다 */
    }
    let dirs = [];
    try {
      dirs = fs.readdirSync(r.dir, { withFileTypes: true }).filter((d) => d.isDirectory() && (d.name === 'Default' || /^Profile \d+$/.test(d.name))).map((d) => d.name);
    } catch {
      continue;
    }
    dirs.sort((a, b) => (a === 'Default' ? -1 : b === 'Default' ? 1 : a.localeCompare(b, 'en', { numeric: true })));
    for (const d of dirs) {
      const file = path.join(r.dir, d, 'Bookmarks');
      if (!fs.existsSync(file)) continue;
      const person = names[d] && names[d].name ? String(names[d].name).slice(0, 60) : d === 'Default' ? '기본' : d;
      out.push({ id: `${r.browser}:${d}`, browser: r.browser, label: `${r.name} · ${person}`, file });
    }
  }
  return out;
}

module.exports = { findBrowserProfiles, roots };
