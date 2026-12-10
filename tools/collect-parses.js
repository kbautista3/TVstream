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
  'https://raw.githubusercontent.com/gaotianliuyun/gao/master/js.json',
  'https://raw.githubusercontent.com/qist/tvbox/master/0707.json',
  'https://raw.githubusercontent.com/qist/tvbox/master/0821.json',
  'https://raw.githubusercontent.com/qist/tvbox/master/0825.json',
  'https://raw.githubusercontent.com/qist/tvbox/master/0826.json',
  'https://raw.githubusercontent.com/qist/tvbox/master/0827.json',
  'https://raw.githubusercontent.com/qist/tvbox/master/367.json',
  'https://raw.githubusercontent.com/qist/tvbox/master/9918.json',
  'https://raw.githubusercontent.com/qist/tvbox/master/99188.json',
  'https://raw.githubusercontent.com/qist/tvbox/master/XYQ.json',
  'https://raw.githubusercontent.com/qist/tvbox/master/fty.json',
  'https://raw.githubusercontent.com/qist/tvbox/master/js.json',
  'https://raw.githubusercontent.com/WDXwang/tvbox-data/main/tvbox.json',
  'https://raw.githubusercontent.com/WDXwang/tvbox-data/main/interfaces.json',
  'https://raw.githubusercontent.com/takeheartt/tvbox-sub/main/tvbox.json',
  'https://raw.githubusercontent.com/Lightconer/tvbox-source/main/tvbox.json',
  'https://raw.githubusercontent.com/jinenge/tvbox/main/tvbox.json',
  'https://raw.githubusercontent.com/thevip001/tvbox-agg/main/apilinks.txt',
  'https://note.9527.nyc.mn/config/view_diary.php?id=54',
  'https://blog.websem.cc/1573.html',
  'https://raw.githubusercontent.com/qist/tvbox/master/README.md',
  'https://raw.githubusercontent.com/gaotianliuyun/gao/master/README.md',
  'https://raw.githubusercontent.com/liu673cn/box/main/README.md',
  'https://raw.githubusercontent.com/whyyy-404/video_freevip/main/README.md',
  'https://raw.githubusercontent.com/ttt12334/video-analytic-interfaces/master/README.md'
];
const CONFIG_LISTS = [
  'https://cdn.jsdelivr.net/gh/lubin776/tvbox-api-backup@main/api_list.json',
  'https://cdn.jsdelivr.net/gh/lubin776/tvbox-api-backup@main/list.txt',
  'https://cdn.jsdelivr.net/gh/felixiao/TVBoxSource@main/tvbox%E9%85%8D%E7%BD%AE%E6%B1%87%E6%80%BB.txt',
  'https://cdn.jsdelivr.net/gh/TVboxorg/TVbox@main/sources.yaml',
  'https://cdn.jsdelivr.net/gh/wuxierj/TVBox@main/README.md',
  'https://raw.githubusercontent.com/lubin776/tvbox-api-backup/main/api_list.json',
  'https://raw.githubusercontent.com/felixiao/TVBoxSource/main/tvbox%E9%85%8D%E7%BD%AE%E6%B1%87%E6%80%BB.txt',
  'https://raw.githubusercontent.com/qist/tvbox/master/README.md',
  'https://raw.githubusercontent.com/gaotianliuyun/gao/master/README.md',
  'https://raw.githubusercontent.com/liu673cn/box/main/README.md'
];
const MAX_CONFIGS = Number(process.env.MAX_CONFIGS || 150);
const DISCOVERY_LIMIT = Number(process.env.DISCOVERY_LIMIT || 25);
const GH_TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
const DISCOVERY_QUERIES = [
  "tvbox in:name,description",
  "tvbox config in:name,description",
  "tvbox parses in:name,description",
  "tvbox 接口 in:name,description",
  "tvbox-api in:name,description",
  "tvbox json in:name,description",
  "tvbox 源 in:name,description",
  "tvbox 解析 in:name,description",
  "tvbox live in:name,description",
  "tvbox spider in:name,description"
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
    const push = (o) => {
      if (!o) return;
      if (typeof o === 'string') { found.push({ name: 'remote', url: o }); return; }
      if (typeof o === 'object') {
        const u = o.url || o.api || o.jx || o.parse || o.parse_url || o.api_url;
        if (typeof u === 'string') found.push({ name: o.name || 'remote', url: u });
      }
    };
    const take = (v) => {
      if (Array.isArray(v)) v.forEach(push);
      else if (v && typeof v === 'object') Object.values(v).forEach(push);
    };
    // 常见：parses / parse / 解析 / spider 等字段；兼容对象和数组
    for (const key of ['parses', 'parse', 'jx', 'parsers', '解析', 'api']) {
      if (j[key] !== undefined) take(j[key]);
    }
    if (Array.isArray(j)) j.forEach(push);
    else if (j.parses === undefined && j.parse === undefined && j.jx === undefined) {
      // 有些配置把 parses 藏在 data/site 下
      for (const key of ['data', 'site', 'config']) if (j[key]) take(j[key]);
    }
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
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 10000);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow', signal: ctrl.signal });
    if (!r.ok) return '';
    return await r.text();
  } catch (e) { return ''; } finally { clearTimeout(t); }
}

async function ghJson(url) {
  const headers = { "Accept": "application/vnd.github+json", "User-Agent": UA };
  if (GH_TOKEN) headers["Authorization"] = "Bearer " + GH_TOKEN;
  const r = await fetch(url, { headers });
  if (!r.ok) throw new Error("GitHub " + r.status);
  return r.json();
}

// 每天用 GitHub Search 发现新出现的 TVBox/解析配置仓库
async function discoverGithubCandidates(add) {
  if (!GH_TOKEN) { console.log("GitHub 发现跳过：未配置 GITHUB_TOKEN"); return; }
  const repos = new Map();
  for (const q of DISCOVERY_QUERIES) {
    try {
      const j = await ghJson("https://api.github.com/search/repositories?q=" + encodeURIComponent(q) + "&sort=updated&order=desc&per_page=20");
      for (const r of j.items || []) repos.set(r.full_name, r);
    } catch (e) { console.log("GitHub 搜索跳过", q, e.message); }
  }
  const list = [...repos.values()].slice(0, DISCOVERY_LIMIT);
  console.log("GitHub 发现仓库", repos.size, "个，检查前", list.length, "个");
  let files = 0;
  for (const repo of list) {
    try {
      const tree = await ghJson(`https://api.github.com/repos/${repo.full_name}/git/trees/${encodeURIComponent(repo.default_branch)}?recursive=1`);
      const paths = (tree.tree || []).filter(x => x.type === "blob" && x.size < 2_000_000 &&
        /(tvbox|parse|parses|config|接口|源|list|api).*\.(json|txt|ya?ml)$/i.test(x.path)).slice(0, 8);
      for (const f of paths) {
        const raw = `https://raw.githubusercontent.com/${repo.full_name}/${repo.default_branch}/${f.path.split("/").map(encodeURIComponent).join("/")}`;
        const text = await get(raw);
        if (!text) continue;
        const found = extractFromText(text);
        found.forEach(x => add(x.name || repo.full_name, x.url));
        files++;
      }
    } catch (e) { /* skip inaccessible repo */ }
  }
  console.log("GitHub 发现配置文件", files, "个");
}

async function collectConfigCandidates(add) {
  const configUrls = new Set();
  for (const src of CONFIG_LISTS) {
    const text = await get(src);
    if (!text) { console.log('skip(配置列表空):', src.slice(0, 80)); continue; }
    const urls = text.match(/https?:\/\/[^\s"'<>，。`]+/g) || [];
    for (const u of urls) {
      if (/\.(json|txt|ya?ml)(\?|$)/i.test(u) || /\/(tv|box|api)(\?|$)/i.test(u)) configUrls.add(u);
    }
  }
  const list = [...configUrls].slice(0, MAX_CONFIGS);
  console.log('配置列表发现', configUrls.size, '个配置，抓取前', list.length, '个');
  let i = 0;
  await Promise.all(Array.from({ length: 10 }, async () => {
    while (i < list.length) {
      const u = list[i++];
      const text = await get(u);
      if (!text) continue;
      const found = extractFromText(text);
      found.forEach(x => add(x.name || 'config', x.url));
    }
  }));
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
  // 每天发现新仓库（GitHub Search）
  await discoverGithubCandidates(add);
  // 深入抓取 TVBox 配置清单里的 parses
  await collectConfigCandidates(add);
  // 保留现有清单里的已知可用
  try {
    const cur = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'parse_apis.json'), 'utf8')).parseApis || [];
    cur.forEach(a => { if (/^https?:/.test(a.url || '')) add(a.name, a.url); });
  } catch (e) { }
  const list = [...map.values()];
  fs.writeFileSync(OUT, JSON.stringify({ updatedAt: new Date().toISOString(), count: list.length, candidates: list }, null, 2));
  console.log(`完成：来源成功 ${okSrc}/${SOURCES.length}，候选去重后 ${list.length} 条 -> data/candidates.json`);
})();
