'use strict';
// 从互联网多个公开来源采集"解析接口"候选，去重归一化为 {url} 模板，写入 data/candidates.json
// 用法: node tools/collect-parses.js
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'data', 'candidates.json');

const SOURCES = [
  'https://cdn.jsdelivr.net/gh/liu673cn/box@main/m.json',
  'https://cdn.jsdelivr.net/gh/gaotianliuyun/gao@master/js.json',
  'https://cdn.jsdelivr.net/gh/gaotianliuyun/gao@master/0821.json',
  'https://cdn.jsdelivr.net/gh/Army121/json@main/vip视频解析接口.txt',
  'https://cdn.jsdelivr.net/gh/whyyy-404/video_freevip@3.7.1/vip-video.user.js',
  'https://cdn.jsdelivr.net/gh/ttt12334/video-analytic-interfaces@master/README.md',
  'https://raw.githubusercontent.com/liu673cn/box/main/m.json',
  'https://raw.githubusercontent.com/gaotianliuyun/gao/master/js.json'
];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';

function cleanJson(raw) {
  let s = String(raw).replace(/^\uFEFF/, '').replace(/\/\*[\s\S]*?\*\//g, '');
  let out = '', inStr = false, esc = false;
  for (let i = 0; i < s.length; i++) { const c = s[i]; if (inStr) { out += c; if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; } else { if (c === '"') { inStr = true; out += c; } else if (c === '/' && s[i + 1] === '/') { i += 2; while (i < s.length && s[i] !== '\n') i++; } else out += c; } }
  return out.replace(/,\s*([}\]])/g, '$1').trim();
}
function norm(t) {
  t = String(t || '').trim().replace(/[),，。]+$/, '');
  if (!/^https?:\/\//i.test(t)) return null;
  if (/\.(png|jpg|jpeg|gif|css|js|ico|svg|webp|jsdelivr\.net|github\.com|githubusercontent\.com)/i.test(t)) return null;
  if (t.includes('{url}')) return t;
  if (t.endsWith('=')) return t + '{url}';
  if (t.includes('url=')) return t.includes('url={') ? t : t + '{url}';
  if (/[?&](jx|v|url)=$/.test(t)) return t + '{url}';
  if (t.includes('?')) return t + '&url={url}';
  return null;
}
function extractFromText(text) {
  const found = [];
  // 1) JSON parses
  try {
    const j = JSON.parse(cleanJson(text));
    const push = (o) => { if (o && o.url) found.push({ name: o.name || 'remote', url: o.url }); };
    if (Array.isArray(j.parses)) j.parses.forEach(push);
    else if (Array.isArray(j)) j.forEach(x => (typeof x === 'string' ? found.push({ name: 'remote', url: x }) : push(x)));
  } catch (e) { /* not json */ }
  // 2) 文本里的 http 链接
  const re = /(https?:\/\/[^\s"'<>，。`()\[\]\\]+)/g; let m;
  while ((m = re.exec(text))) {
    const u = m[1];
    if (!/url=|jiexi|\/jx|parse|viewexi|\?v=|\?jx=/i.test(u)) continue;
    found.push({ name: 'web', url: u });
  }
  return found;
}
async function get(url) {
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 20000);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow', signal: ctrl.signal });
    if (!r.ok) return '';
    return await r.text();
  } catch (e) { return ''; } finally { clearTimeout(t); }
}

(async () => {
  const map = new Map();
  const add = (name, tpl) => { const u = norm(tpl); if (!u) return; if (!map.has(u)) map.set(u, { name: (name || 'remote').slice(0, 20), url: u }); };
  let okSrc = 0;
  for (const src of SOURCES) {
    const text = await get(src);
    if (!text) { console.log('skip(空):', src.slice(0, 70)); continue; }
    okSrc++;
    const list = extractFromText(text);
    list.forEach(x => add(x.name, x.url));
    console.log('采集', src.split('/').slice(-2).join('/'), '候选+', list.length, '累计', map.size);
  }
  // 保留现有清单里的已知可用
  try {
    const cur = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'parse_apis.json'), 'utf8')).parseApis || [];
    cur.forEach(a => { if (/^https?:/.test(a.url || '')) add(a.name, a.url); });
  } catch (e) { }
  const list = [...map.values()];
  fs.writeFileSync(OUT, JSON.stringify({ updatedAt: new Date().toISOString(), count: list.length, candidates: list }, null, 2));
  console.log(`完成：来源成功 ${okSrc}/${SOURCES.length}，候选去重后 ${list.length} 条 -> data/candidates.json`);
})();
