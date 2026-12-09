'use strict';

// pkg 打包后 Node 不带 inspector 模块，playwright-core 会 require 它：给个空实现
try {
  const Module = require('module');
  const _origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'inspector') {
      return { Session: class { constructor() { } connect() { } post() { } on() { } disconnect() { } } };
    }
    return _origLoad.call(this, request, parent, isMain);
  };
} catch (e) { }

const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Readable } = require('stream');
const { execFile } = require('child_process');
const cheerio = require('cheerio');

// 防崩：任何未捕获异常/未处理 Promise 只记录，不让进程退出
process.on('uncaughtException', (e) => { try { console.error('[uncaught]', e && e.stack || e); } catch (_) { } });
process.on('unhandledRejection', (e) => { try { console.error('[unhandledRejection]', e && e.stack || e); } catch (_) { } });

const app = express();
const PORT = process.env.PORT || 8790;
const HOST = process.env.HOST || '127.0.0.1';
const IS_PKG = !!process.pkg;
// exe 版：数据目录按优先级探测（AppData → exe 同目录 → 临时目录），避免只读/受限目录
function pickBase() {
  const exeDir = path.dirname(process.execPath);
  const cands = [
    path.join(process.env.LOCALAPPDATA || '', 'TVStreamWeb'),
    path.join(exeDir, 'TVStreamWeb_Data'),
    path.join(os.tmpdir(), 'TVStreamWeb')
  ];
  for (const c of cands) {
    if (!c || c.startsWith('TVStreamWeb')) continue;
    try {
      fs.mkdirSync(path.join(c, 'data'), { recursive: true });
      const probe = path.join(c, '.write-test');
      fs.writeFileSync(probe, 'x'); fs.unlinkSync(probe);
      return c;
    } catch (e) { }
  }
  return path.join(os.tmpdir(), 'TVStreamWeb');
}
const BASE = process.env.TVSTREAM_BASE || (IS_PKG ? pickBase() : __dirname);
const DATA = path.join(BASE, 'data');
function ensureUserData() {
  if (!IS_PKG && !process.env.TVSTREAM_BASE) return;
  try {
    fs.mkdirSync(DATA, { recursive: true });
    const tmp = path.join(BASE, 'tmp');
    fs.mkdirSync(tmp, { recursive: true });
    process.env.TMP = tmp; process.env.TEMP = tmp;
    const def = path.join(__dirname, 'data');
    for (const f of fs.readdirSync(def)) {
      if (!/\.json$/i.test(f)) continue;
      const dst = path.join(DATA, f);
      if (!fs.existsSync(dst)) fs.copyFileSync(path.join(def, f), dst);
    }
  } catch (e) { console.error('[ensureUserData]', e.message); }
}
ensureUserData();
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

app.use(express.json({ limit: '6mb' }));
// 前端资源一律不缓存，避免浏览器拿旧版 index/app.js 导致「解析失败」
app.use(express.static(path.join(__dirname, 'public'), {
  etag: false, lastModified: false,
  setHeaders: (res) => { res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate'); res.setHeader('Pragma', 'no-cache'); }
}));

// ---------------- 数据文件 ----------------
function dpath(n) { return path.join(DATA, n); }
function readJson(n, fb) { try { return JSON.parse(fs.readFileSync(dpath(n), 'utf8')); } catch (e) { return fb; } }
function writeJson(n, o) { try { fs.mkdirSync(DATA, { recursive: true }); } catch (e) { } fs.writeFileSync(dpath(n), JSON.stringify(o, null, 2)); }
function logLine(msg) {
  try { fs.appendFileSync(dpath('update.log'), `[${new Date().toISOString()}] ${msg}\n`); } catch (e) { }
}

// ---------------- 平台识别 ----------------
const PLATFORMS = [
  { id: 'iqiyi', name: '爱奇艺', hosts: ['iqiyi.com', 'iq.com'] },
  { id: 'tencent', name: '腾讯视频', hosts: ['v.qq.com', 'qq.com'] },
  { id: 'youku', name: '优酷', hosts: ['youku.com', 'tudou.com'] },
  { id: 'mgtv', name: '芒果TV', hosts: ['mgtv.com'] },
  { id: 'bilibili', name: 'B站', hosts: ['bilibili.com', 'b23.tv'] },
];
function detectPlatform(url) {
  try {
    const h = new URL(url).hostname.toLowerCase();
    for (const p of PLATFORMS) {
      if (p.hosts.some(x => h === x || h.endsWith('.' + x) || h.includes(x))) return p.id;
    }
  } catch (e) { }
  return null;
}
function platformName(id) { const p = PLATFORMS.find(x => x.id === id); return p ? p.name : (id || '通用'); }

// ---------------- 网络工具 ----------------
function curlText(url, referer, timeoutSec) {
  return new Promise((resolve, reject) => {
    const args = ['-sL', '--max-time', String(timeoutSec), '-A', UA];
    if (referer) args.push('-e', referer);
    args.push(url);
    execFile('curl', args, { maxBuffer: 48 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
      if (stdout && stdout.length) return resolve(stdout);
      if (err) return reject(err);
      resolve(stdout || '');
    });
  });
}

// 优先系统 curl（本机 Node 直连部分 IP 会被挡，curl 走系统代理能通），失败回退 fetch。
async function fetchText(url, referer, timeout = 15000, retries = 2) {
  const sec = Math.max(5, Math.ceil(timeout / 1000));
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try { return await curlText(url, referer, sec); }
    catch (e) { lastErr = e; }
    await new Promise((res) => setTimeout(res, 400));
  }
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeout);
    const headers = { 'User-Agent': UA };
    if (referer) headers['Referer'] = referer;
    const r = await fetch(url, { headers, redirect: 'follow', signal: ctrl.signal });
    const txt = await r.text();
    clearTimeout(t);
    return txt;
  } catch (e) { throw lastErr || e; }
}

function absUrl(base, link) {
  if (!link) return '';
  if (/^https?:\/\//i.test(link)) return link;
  try { return new URL(link, base).href; } catch (e) { return link; }
}
// 给单个源的网络请求加超时护栏，避免慢源拖垮整次搜索
function withTimeout(p, ms, fb) {
  return Promise.race([p, new Promise((r) => setTimeout(() => r(fb), ms))]);
}

// ---------------- cheerio 选择器解析（"css" / "css@attr" / ":self@attr"） ----------------
function pick($, el, sel) {
  if (!sel) return '';
  const at = sel.indexOf('@');
  const css = at >= 0 ? sel.slice(0, at) : sel;
  const attr = at >= 0 ? sel.slice(at + 1) : '';
  let node;
  if (css === ':self') node = $(el);
  else node = $(el).find(css).first();
  if (!node || node.length === 0) return '';
  return attr ? (node.attr(attr) || '').trim() : node.text().trim();
}

// ---------------- 解析接口 ----------------
function buildParseUrl(tpl, raw) {
  const enc = encodeURIComponent(raw);
  if (tpl.includes('{encodeUrl}')) return tpl.replace('{encodeUrl}', enc);
  if (tpl.includes('{url}')) return tpl.replace('{url}', enc);
  if (tpl.endsWith('=')) return tpl + enc;
  if (tpl.includes('?')) return tpl + '&url=' + enc;
  return tpl + '?url=' + enc;
}
function firstMediaUrl(text) {
  const m = String(text).match(/https?:\/\/[^\s"'<>]+\.(?:m3u8|mp4)[^\s"'<>]*/i);
  return m ? m[0] : null;
}
async function resolveJsonApi(api, raw, timeout = 15000, retries = 2) {
  const target = buildParseUrl(api.url, raw);
  const body = await fetchText(target, api.referer || undefined, timeout, retries);
  try {
    const j = JSON.parse(body);
    const keys = ['url', 'playUrl', 'play_url', 'm3u8', 'src'];
    for (const k of keys) if (typeof j[k] === 'string' && j[k].startsWith('http')) return j[k];
    if (j.data && typeof j.data === 'object') for (const k of keys) if (typeof j.data[k] === 'string' && j.data[k].startsWith('http')) return j.data[k];
  } catch (e) { /* not json */ }
  return firstMediaUrl(body);
}
async function resolveRegexApi(api, raw, timeout = 15000, retries = 2) {
  const target = buildParseUrl(api.url, raw);
  const body = await fetchText(target, api.referer || undefined, timeout, retries);
  if (api.regex) {
    try { const m = body.match(new RegExp(api.regex)); if (m) return m[0]; } catch (e) { }
  }
  return firstMediaUrl(body);
}
// 测试用：更短超时、少重试，避免个别死接口把整轮拖很久
async function testApiDirect(api, raw) {
  return api.type === 'regex' ? resolveRegexApi(api, raw, 7000, 1) : resolveJsonApi(api, raw, 7000, 1);
}

// ---------------- 解析源健康检测（判活/停放/赌博/死链） ----------------
const GAMB_RE = /(澳门|博彩|娱乐场|注册送|棋牌|彩票|尊龙|太阳城|威尼斯|真人视讯|捕鱼|投注|电子游艺|首存|返水|六合彩)/;
const PARKED_RE = /(for sale|has expired|domain may be|buy this domain|this domain|域名.*(出售|转让|过期)|网站.*(出售|转让)|配资|官网首页)/i;
function classifyPage(html) {
  const h = String(html || '');
  return {
    parked: PARKED_RE.test(h),
    gambling: GAMB_RE.test(h),
    player: /(artplayer|dplayer|ckplayer|hls\.js|xgplayer|tcplayer|videojs|new\s+Hls\s*\(|<video|\.m3u8)/i.test(h),
    len: h.length
  };
}
async function checkParseApis(sample) {
  const cfg = readJson('api_sources.json', { samples: {}, sampleVideoUrl: '' });
  const s = sample || (cfg.samples && cfg.samples.tencent) || cfg.sampleVideoUrl || 'https://v.qq.com/x/cover/mzc00200mp8vo9b.html';
  const list = (readJson('parse_apis.json', { parseApis: [] }).parseApis) || [];
  const out = [];
  for (const api of list) {
    const rec = { ...api };
    try {
      const body = await fetchText(buildParseUrl(api.url, s), undefined, 6000, 0);
      const c = classifyPage(body);
      let health = 'ok';
      if (c.gambling) health = 'gambling';
      else if (c.parked) health = 'parked';
      else if (c.len < 800) health = 'dead';
      if (api.type === 'json' || api.type === 'regex') {
        let direct = null;
        try { direct = api.type === 'regex' ? await resolveRegexApi(api, s, 8000, 1) : await resolveJsonApi(api, s, 8000, 1); } catch (e) { }
        rec.ok = !!(direct && /^https?:/.test(direct));
        if (!rec.ok && health === 'ok') health = 'dead';
      }
      rec.health = health;
      rec.hasPlayer = c.player;
    } catch (e) {
      rec.health = 'dead';
    }
    rec.lastCheck = Date.now();
    out.push(rec);
  }
  writeJson('parse_apis.json', { parseApis: out });
  logLine(`解析源健康检测：${out.filter(a => a.health === 'ok').length}/${out.length} 可用`);
  return out;
}
function loadApis() {
  return (readJson('parse_apis.json', { parseApis: [] }).parseApis || []).filter(a => a.enabled !== false);
}
function apisOrderedFor(platformId, wantApi) {
  let list = loadApis().map(a => {
    const pf = Array.isArray(a.platforms) ? a.platforms : [];
    let platRank = 1;
    if (platformId) platRank = pf.includes(platformId) ? 0 : (pf.length === 0 ? 1 : 2);
    return { a, platRank };
  }).sort((x, y) => (x.platRank - y.platRank) || ((x.a.priority || 0) - (y.a.priority || 0))).map(x => x.a);
  if (wantApi) {
    const pref = list.find(a => a.id === wantApi);
    if (pref) list = [pref, ...list.filter(a => a.id !== wantApi)];
  }
  return list;
}
async function resolveWithApis(raw, wantApi, platformId) {
  const apis = apisOrderedFor(platformId, wantApi);
  const tried = [];
  for (const api of apis) {
    if (api.type === 'webview') continue;
    try {
      const direct = api.type === 'regex' ? await resolveRegexApi(api, raw) : await resolveJsonApi(api, raw);
      if (direct && direct.startsWith('http')) return { direct, api: api.name, apiId: api.id, tried };
      tried.push({ api: api.name, ok: false });
    } catch (e) {
      tried.push({ api: api.name, ok: false, err: e.message });
    }
  }
  return { direct: null, tried };
}

// ---------------- 抓取候选（TVBox/CatVod parses / 数组 / 文本） ----------------
function cleanJson(raw) {
  let s = String(raw).replace(/^\uFEFF/, '');
  s = s.replace(/\/\*[\s\S]*?\*\//g, '');
  let out = '', inStr = false, esc = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) { out += c; if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; }
    else {
      if (c === '"') { inStr = true; out += c; }
      else if (c === '/' && s[i + 1] === '/') { i += 2; while (i < s.length && s[i] !== '\n') i++; }
      else out += c;
    }
  }
  return out.replace(/,\s*([}\]])/g, '$1').trim();
}
function normalizeTpl(url) {
  const u = String(url).trim();
  if (!/^https?:\/\//i.test(u)) return null;
  if (u.includes('{url}') || u.includes('{encodeUrl}')) return u;
  if (u.endsWith('=')) return u + '{url}';
  if (u.includes('?')) return u + '&url={url}';
  return u + '?url={url}';
}
function extractCandidates(text) {
  const out = new Map();
  const c = cleanJson(text);
  try {
    const root = JSON.parse(c);
    if (root && Array.isArray(root.parses)) {
      for (const o of root.parses) {
        if (!o || !/^https?:\/\//i.test(String(o.url || ''))) continue;
        const tpl = normalizeTpl(o.url); if (!tpl) continue;
        const type = (o.type === 0) ? 'webview' : 'json';
        if (!out.has(tpl)) out.set(tpl, { name: o.name || 'remote', url: tpl, type });
      }
    } else if (Array.isArray(root)) {
      for (const el of root) {
        if (typeof el === 'string') { const t = normalizeTpl(el); if (t && !out.has(t)) out.set(t, { name: 'remote', url: t, type: 'json' }); }
        else if (el && /^https?:\/\//i.test(String(el.url || ''))) {
          const t = normalizeTpl(el.url); if (t && !out.has(t)) out.set(t, { name: el.name || 'remote', url: t, type: el.type === 0 ? 'webview' : 'json' });
        }
      }
    }
  } catch (e) { /* fallback */ }
  if (out.size === 0) {
    const re = /https?:\/\/[^\s"'<>()[\]\\]+/g; let m;
    while ((m = re.exec(text))) {
      let u = m[0].replace(/[.,)。，\])]+$/, '');
      if (/github\.com|\.jar$|\.png$|\.jpg$|\.apk$/i.test(u)) continue;
      if (!/url=|parse|jiexi|\/jx|\?url/i.test(u)) continue;
      const t = normalizeTpl(u); if (t && !out.has(t)) out.set(t, { name: 'remote', url: t, type: 'json' });
    }
  }
  return [...out.values()];
}

// ---------------- 定时任务 + 更新逻辑 ----------------
let updateRunning = false;

function defaultSchedule() { return { enabled: true, hour: 3, minute: 0, lastRunTs: 0, nextRunTs: 0, lastResult: '' }; }
function getSchedule() { return Object.assign(defaultSchedule(), readJson('schedule.json', {})); }
function saveSchedule(s) { writeJson('schedule.json', s); return s; }
function computeNext(s, from = Date.now()) {
  const d = new Date(from);
  d.setHours(Number(s.hour) || 0, Number(s.minute) || 0, 0, 0);
  if (d.getTime() <= from) d.setDate(d.getDate() + 1);
  return d.getTime();
}

async function runParseApiUpdate(opts = {}) {
  if (updateRunning) return { skipped: true, reason: '正在更新中，请稍后再试' };
  updateRunning = true;
  try {
    const cfg = readJson('api_sources.json', { sources: [], samples: {}, sampleVideoUrl: '' });
    const samples = cfg.samples || {};
    const defSample = opts.sample || cfg.sampleVideoUrl || samples.default || 'https://v.qq.com/x/cover/mzc00200mp8vo9b.html';
    const candidates = new Map();
    let fetched = 0;
    await Promise.all((cfg.sources || []).map(async (src) => {
      try {
        const text = await fetchText(src, undefined, 15000, 1);
        const list = extractCandidates(text);
        if (list.length) fetched++;
        for (const c of list) if (!candidates.has(c.url)) candidates.set(c.url, c);
      } catch (e) { logLine(`抓取失败 ${src}: ${e.message}`); }
    }));
    // webview 型需要浏览器嗅探，服务端无法直接驱动，测试/保存时排除
    const list = [...candidates.values()].filter(c => c.type !== 'webview').slice(0, 120);
    const tested = [];
    const batchSize = 10;
    for (let i = 0; i < list.length; i += batchSize) {
      const batch = list.slice(i, i + batchSize);
      const part = await Promise.all(batch.map(async (c, k) => {
        const platform = c.platform || detectPlatform(c.url) || null;
        const sample = (platform && samples[platform]) || defSample;
        const api = { id: `remote_${i + k}`, name: c.name, type: c.type, url: c.url, enabled: true, priority: i + k + 1, platforms: c.platforms || (platform ? [platform] : []) };
        const t0 = Date.now();
        let ok = false;
        try {
          const direct = await testApiDirect(api, sample);
          ok = !!(direct && direct.startsWith('http'));
        } catch (e) { ok = false; }
        return { api, ok, latency: Date.now() - t0 };
      }));
      tested.push(...part);
    }
    const working = tested.filter(t => t.ok).sort((a, b) => a.latency - b.latency);
    const saved = working.map((t, i) => ({ ...t.api, priority: i + 1, score: 1, latencyMs: t.latency, lastTestTs: Date.now(), ok: true }));
    // 保留手工精选的 iframe/webview 解析源（服务端测不了，不能被刷新冲掉）
    const prevApis = (readJson('parse_apis.json', { parseApis: [] }).parseApis) || [];
    const keepIframe = prevApis.filter(a => a.type === 'iframe' || a.type === 'webview').map(a => ({ ...a }));
    const merged = [...saved, ...keepIframe];
    if (merged.length) {
      merged.forEach((a, i) => { a.priority = i + 1; });
      writeJson('parse_apis.json', { parseApis: merged });
    }
    const info = `抓取 ${fetched}/${(cfg.sources || []).length} 源 · 候选 ${list.length} · 可用 ${saved.length}`;
    const prev = readJson('last_update.json', {});
    writeJson('last_update.json', { ts: Date.now(), info, fetched, candidates: list.length, working: saved.length, nextRunTs: prev.nextRunTs || (getSchedule().nextRunTs || 0) });
    logLine(`更新完成：${info}` + (saved.length ? '' : '（无可用接口，保留旧清单）'));
    return { fetched, candidates: list.length, working: working.length, saved: saved.length, info, keptOld: saved.length === 0, list: saved.map(x => ({ name: x.name, type: x.type, url: x.url, latencyMs: x.latencyMs, platforms: x.platforms })) };
  } finally {
    updateRunning = false;
  }
}

let scheduleTimer = null, schedulePoll = null;
async function runScheduledUpdate(reason) {
  const s = getSchedule();
  logLine(`定时更新触发（${reason}）`);
  try {
    const r = await runParseApiUpdate({});
    s.lastResult = r.skipped ? `跳过：${r.reason}` : `${new Date().toLocaleString()} ${r.info}`;
  } catch (e) {
    s.lastResult = `失败：${e.message}`;
    logLine(`定时更新失败：${e.message}`);
  }
  s.lastRunTs = Date.now();
  s.nextRunTs = computeNext(s);
  saveSchedule(s);
  // 同步到 last_update
  try {
    const lu = readJson('last_update.json', {}); lu.nextRunTs = s.nextRunTs; writeJson('last_update.json', lu);
  } catch (e) { }
}
function armScheduleTimer() {
  const s = getSchedule();
  if (scheduleTimer) { clearTimeout(scheduleTimer); scheduleTimer = null; }
  if (!s.enabled) return;
  if (!s.nextRunTs) { s.nextRunTs = computeNext(s); saveSchedule(s); }
  const delay = Math.max(0, s.nextRunTs - Date.now());
  scheduleTimer = setTimeout(async () => {
    await runScheduledUpdate('到点');
    armScheduleTimer();
  }, Math.min(delay, 2147483647));
}
function startScheduler() {
  const s = getSchedule();
  if (s.enabled) {
    if (!s.nextRunTs) { s.nextRunTs = computeNext(s); saveSchedule(s); }
    if (Date.now() >= s.nextRunTs) {
      // 错过时点（服务重启/电脑休眠），启动即补跑一次
      runScheduledUpdate('补跑').then(() => armScheduleTimer());
    } else {
      armScheduleTimer();
    }
  }
  if (!schedulePoll) {
    schedulePoll = setInterval(() => {
      const cur = getSchedule();
      if (cur.enabled && cur.nextRunTs && Date.now() >= cur.nextRunTs && !updateRunning) {
        runScheduledUpdate('轮询').then(() => armScheduleTimer());
      }
    }, 60000);
  }
}

// ---------------- 广告分片过滤（m3u8，尽力而为） ----------------
const AD_URI_RE = /(?:^|[\/_\-.?=&])(ad|ads|advert|preroll|midroll|postroll|sponsor)(?:[\/_\-.?=&]|$)/i;
function filterAdLines(text) {
  const lines = text.split('\n');
  const out = [];
  let removed = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    if (t === '' || t.startsWith('#')) { out.push(line); continue; }
    if (AD_URI_RE.test(t)) { removed++; continue; }
    out.push(line);
  }
  return { text: out.join('\n'), removed };
}

// ---------------- API ----------------
app.get('/api/config', (req, res) => {
  res.json({
    sources: (readJson('sources.json', { sources: [] }).sources) || [],
    parseApis: (readJson('parse_apis.json', { parseApis: [] }).parseApis) || [],
    apiSources: readJson('api_sources.json', { sources: [], samples: {}, sampleVideoUrl: '' }),
    lastUpdate: readJson('last_update.json', { ts: 0, info: '' }),
    schedule: getSchedule(),
    platforms: PLATFORMS.map(p => ({ id: p.id, name: p.name }))
  });
});

app.post('/api/config', (req, res) => {
  const { sources, parseApis, apiSources } = req.body || {};
  if (Array.isArray(sources)) writeJson('sources.json', { sources });
  if (Array.isArray(parseApis)) writeJson('parse_apis.json', { parseApis });
  if (apiSources) writeJson('api_sources.json', apiSources);
  res.json({ ok: true });
});

app.get('/api/health', (req, res) => {
  res.json({ ok: true, ts: Date.now(), updateRunning, apiCount: loadApis().length, schedule: getSchedule() });
});
app.get('/api/debug-dom', async (req, res) => {
  try { const html = await dumpDom(String(req.query.url || '')); res.json({ ok: true, len: html.length, links: (html.match(/mgtv\.com\/b\//g) || []).length }); }
  catch (e) { res.json({ ok: false, error: e.message }); }
});
app.get('/api/debug-browser', async (req, res) => {
  try {
    const b = await getOfficialBrowser(); const out = { ok: true, version: b.version(), exe: process.execPath };
    if (req.query.url) {
      const ctx = await b.newContext({ viewport: { width: 1366, height: 900 }, userAgent: UA });
      const p = await ctx.newPage();
      try {
        await p.goto(String(req.query.url), { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(e => { out.gotoErr = e.message; });
        await p.waitForTimeout(5000);
        out.title = await p.title().catch(() => '');
        const html = await p.content().catch(() => '');
        out.htmlLen = html.length; out.mgtvLinks = (html.match(/mgtv\.com\/b\//g) || []).length;
        out.text = String(await p.evaluate('document.body.innerText').catch(() => '')).slice(0, 120);
        if (req.query.find && OFFICIAL_SEARCH[req.query.find]) {
          out.samples = await p.evaluate(`(function(){var re=new RegExp(${JSON.stringify(OFFICIAL_SEARCH[req.query.find].re)});var out=[];document.querySelectorAll('a[href]').forEach(function(a){var h=a.href||'';if(!re.test(h))return;var im=a.querySelector('img');out.push({h:h.slice(0,80),t:(a.getAttribute('title')||'').slice(0,30),alt:im?(im.alt||'').slice(0,30):'',txt:(a.textContent||'').trim().slice(0,30)})});return out.slice(0,6)})()`).catch(e => 'ERR ' + e.message);
        }
      } finally { await ctx.close().catch(() => { }); }
    }
    res.json(out);
  } catch (e) { res.json({ ok: false, error: e.message, exe: process.execPath }); }
});

// 定时配置
app.get('/api/schedule', (req, res) => res.json(getSchedule()));
app.post('/api/schedule', (req, res) => {
  const b = req.body || {};
  const s = getSchedule();
  if (typeof b.enabled === 'boolean') s.enabled = b.enabled;
  if (b.hour != null) s.hour = Math.max(0, Math.min(23, parseInt(b.hour, 10) || 0));
  if (b.minute != null) s.minute = Math.max(0, Math.min(59, parseInt(b.minute, 10) || 0));
  s.nextRunTs = computeNext(s);
  saveSchedule(s);
  armScheduleTimer();
  res.json({ ok: true, schedule: s });
});
app.post('/api/schedule/run-now', async (req, res) => {
  try {
    const r = await runParseApiUpdate({ sample: (req.body && req.body.sample) || undefined });
    const s = getSchedule();
    s.lastRunTs = Date.now();
    s.lastResult = r.skipped ? `跳过：${r.reason}` : `${new Date().toLocaleString()} ${r.info}`;
    s.nextRunTs = computeNext(s);
    saveSchedule(s);
    res.json({ ok: true, result: r, schedule: s });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ---------------- MacCMS(苹果CMS) 采集源 ----------------
function parseMaccmsList(vod_play_from, vod_play_url) {
  const froms = String(vod_play_from || '').split('$$$');
  const groups = String(vod_play_url || '').split('$$$');
  const lines = [];
  groups.forEach((g, i) => {
    if (!g) return;
    const eps = g.split('#').map((s, ei) => {
      const k = s.indexOf('$');
      const name = k >= 0 ? s.slice(0, k) : '';
      const url = k >= 0 ? s.slice(k + 1) : s;
      return { index: ei, name: name || ('第' + (ei + 1) + '集'), playUrl: url, direct: /\.(m3u8|mp4)(\?|$)/i.test(url) };
    }).filter(e => e.playUrl);
    if (!eps.length) return;
    lines.push({ from: froms[i] || ('线路' + (i + 1)), direct: eps.every(e => e.direct), episodes: eps });
  });
  // 直链线路优先
  lines.sort((a, b) => (b.direct ? 1 : 0) - (a.direct ? 1 : 0));
  return lines;
}
async function maccmsSearch(s, kw) {
  const api = s.api;
  const url = api + (api.includes('?') ? '&' : '?') + 'ac=detail&wd=' + encodeURIComponent(kw);
  const body = await fetchText(url, undefined, 8000, 1);
  let j;
  try { j = JSON.parse(body); } catch (e) { j = JSON.parse(body.replace(/^\uFEFF/, '')); }
  const list = (j && j.list) || [];
  return list.slice(0, 30).map((v) => ({
    id: `${s.name}_${v.vod_id}`,
    vodId: v.vod_id,
    title: v.vod_name || '',
    cover: v.vod_pic || '',
    remarks: v.vod_remarks || '',
    year: v.vod_year || '',
    typeName: v.type_name || v.vod_class || '',
    sourceName: s.name,
    sourceType: 'maccms',
    playFrom: v.vod_play_from || '',
    playUrl: v.vod_play_url || ''
  }));
}

// 搜索
app.post('/api/search', async (req, res) => {
  const kw = String((req.body && req.body.keyword) || '').trim();
  if (!kw) return res.json({ items: [] });
  const sources = ((readJson('sources.json', { sources: [] }).sources) || []).filter(s => s.enabled !== false);
  const results = [];
  await Promise.all(sources.map(async (s) => {
    try {
      if (s.type === 'maccms' && s.api) { results.push(...(await withTimeout(maccmsSearch(s, kw), 4500, []))); return; }
      const rawUrl = String(s.searchUrl || '').replace('{kw}', encodeURIComponent(kw));
      const url = absUrl(s.baseUrl, rawUrl);
      const html = await fetchText(url, s.baseUrl, 12000);
      const $ = cheerio.load(html);
      $(s.listSelector).each((i, el) => {
        const title = pick($, el, s.titleSelector);
        const link = pick($, el, s.linkSelector);
        if (!title || !link) return;
        results.push({
          id: `${s.name}_${i}`, title,
          cover: absUrl(s.baseUrl, pick($, el, s.coverSelector)),
          remarks: pick($, el, s.remarksSelector),
          sourceName: s.name, sourceType: 'html',
          detailUrl: absUrl(s.baseUrl, link)
        });
      });
    } catch (e) { /* skip failing source */ }
  }));
  res.json({ items: results });
});

// 详情
app.post('/api/detail', async (req, res) => {
  const item = (req.body && req.body.item) || {};
  const sources = (readJson('sources.json', { sources: [] }).sources) || [];
  const s = sources.find(x => x.name === item.sourceName);
  try {
    if (item.sourceType === 'maccms' || (s && s.type === 'maccms')) {
      let playFrom = item.playFrom, playUrl = item.playUrl;
      if (!playUrl && s && s.api && item.vodId) {
        const url = s.api + (s.api.includes('?') ? '&' : '?') + 'ac=detail&ids=' + item.vodId;
        const body = await fetchText(url, undefined, 8000, 1);
        const j = JSON.parse(body.replace(/^\uFEFF/, ''));
        const v = (j.list || [])[0] || {};
        playFrom = v.vod_play_from; playUrl = v.vod_play_url;
      }
      const lines = parseMaccmsList(playFrom, playUrl);
      const def = lines[0] || { episodes: [] };
      return res.json({ item, lines, episodes: def.episodes });
    }
    if (!s) return res.json({ item, lines: [], episodes: [] });
    const html = await fetchText(item.detailUrl, s.baseUrl, 12000);
    const $ = cheerio.load(html);
    const eps = []; let idx = 0;
    $(s.detailEpisodeSelector).each((i, el) => {
      const link = pick($, el, s.detailLinkSelector || ':self@href');
      if (!link) return;
      const name = $(el).text().trim() || `第${idx + 1}集`;
      eps.push({ index: idx, name, playUrl: absUrl(s.baseUrl, link), direct: false });
      idx++;
    });
    res.json({ item, lines: [{ from: '默认', direct: false, episodes: eps }], episodes: eps });
  } catch (e) {
    res.json({ item, lines: [], episodes: [], error: e.message });
  }
});

// 解析：播放页 URL -> 直链，或返回 iframe 解析候选
async function tryExtractFromPage(raw) {
  try { const html = await fetchText(raw, raw, 12000, 1); const m = firstMediaUrl(html); if (m) return m; } catch (e) { }
  return null;
}
app.get('/api/resolve', async (req, res) => {
  const raw = String(req.query.url || '');
  const wantApi = req.query.api;
  const platform = req.query.platform || detectPlatform(raw) || null;
  if (!raw) return res.status(400).json({ error: 'no url' });
  if (/\.(m3u8|mp4)(\?|$)/i.test(raw)) return res.json({ direct: raw, api: 'direct', platform });
  try {
    // 官方平台页：直接走 iframe 解析源（不抓播放页，避免慢/超时）；未知页才尝试抽 m3u8 / JSON 解析
    if (!platform) {
      const ex = await tryExtractFromPage(raw);
      if (ex) return res.json({ direct: ex, api: 'page-extract', platform, platformName: platformName(platform) });
      const r = await resolveWithApis(raw, wantApi, platform);
      if (r.direct) return res.json({ direct: r.direct, api: r.api, platform, platformName: platformName(platform), tried: r.tried });
    }
    // iframe 候选：优先只给"健康(ok/未检测)"的源；全被判死后回退到全部
    let iframeAll = apisOrderedFor(platform, wantApi).filter(a => a.type === 'iframe' || a.type === 'webview');
    const healthyIframes = iframeAll.filter(a => !a.health || a.health === 'ok');
    let iframePick = healthyIframes.length ? healthyIframes : iframeAll;
    // 按平台把已知可用的源按优先级排前
    const PREF = { tencent: ['lxyy', 'aibox', '45'], iqiyi: ['aibox', '45'], youku: ['aibox', '45'], mgtv: ['45', 'aibox'], bilibili: ['lxyy', 'aibox'] };
    let prefNames = platform ? PREF[platform] : null;
    if (platform === 'tencent' && (/\/x\/page\//.test(raw) || /\/x\/cover\/[0-9A-Za-z]+\.html/.test(raw))) prefNames = ['aibox'];
    if (prefNames) {
      const ordered = [];
      prefNames.forEach(n => iframePick.forEach(a => { if (!ordered.includes(a) && String(a.name || '').toLowerCase().includes(n)) ordered.push(a); }));
      const rest = iframePick.filter(a => !ordered.includes(a));
      iframePick = ordered.concat(rest);
    }
    const iframes = iframePick.map(a => ({ name: a.name, url: buildParseUrl(a.url, raw), health: a.health || 'unknown', verified: !!a.verified }));
    if (iframes.length) return res.json({ direct: null, platform, platformName: platformName(platform), iframes });
    // 没有 iframe 源则退回 JSON 解析
    const r2 = await resolveWithApis(raw, wantApi, platform);
    res.json({ direct: r2.direct, api: r2.api, platform, platformName: platformName(platform), iframes: [], tried: r2.tried });
  } catch (e) {
    res.json({ direct: null, platform, error: e.message });
  }
});

// 手动抓取 + 测试
app.post('/api/update-parse-apis', async (req, res) => {
  try {
    const r = await runParseApiUpdate({ sample: (req.body && req.body.sample) || undefined });
    if (!r.skipped) {
      const s = getSchedule();
      s.lastRunTs = Date.now();
      s.lastResult = `${new Date().toLocaleString()} ${r.info}`;
      s.nextRunTs = computeNext(s);
      saveSchedule(s);
    }
    res.json(r);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// 重测现有接口
app.post('/api/test-apis', async (req, res) => {
  const cfg = readJson('api_sources.json', { samples: {}, sampleVideoUrl: '' });
  const samples = cfg.samples || {};
  const defSample = (req.body && req.body.sample) || cfg.sampleVideoUrl || samples.default || 'https://v.qq.com/x/cover/mzc00200mp8vo9b.html';
  const list = (readJson('parse_apis.json', { parseApis: [] }).parseApis) || [];
  const out = [];
  for (const api of list) {
    if (api.type === 'webview') { out.push({ ...api }); continue; }
    const platform = (Array.isArray(api.platforms) && api.platforms[0]) || null;
    const sample = (platform && samples[platform]) || defSample;
    const t0 = Date.now();
    let ok = false;
    try {
      const direct = await testApiDirect(api, sample);
      ok = !!(direct && direct.startsWith('http'));
    } catch (e) { ok = false; }
    out.push({ ...api, ok, latencyMs: Date.now() - t0, lastTestTs: Date.now() });
  }
  writeJson('parse_apis.json', { parseApis: out });
  res.json({ ok: true, parseApis: out });
});

// 深度实测（真实无头浏览器）：判断每个解析源是否真的出画面
app.post('/api/deep-check', (req, res) => {  if (IS_PKG || process.versions.electron) return res.json({ ok: false, error: '桌面版不支持本机深度检测，请在 GitHub Actions 云端跑，再用「从 GitHub 同步」拉结果' });
  const sample = (req.body && req.body.sample) || '';
  const args = [path.join(__dirname, 'tools', 'verify-parses.js')];
  if (sample) args.push(sample);
  execFile(process.execPath, args, { cwd: __dirname, timeout: 600000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
    const outStr = String(stdout || '').trim();
    const lines = outStr.split('\n').filter(Boolean);
    let summary = { ok: !err, raw: lines[lines.length - 1] || String(stderr || '') };
    try { summary = JSON.parse(lines[lines.length - 1]); } catch (e) { }
    const list = (readJson('parse_apis.json', { parseApis: [] }).parseApis) || [];
    res.json({ ...summary, parseApis: list });
  });
});

// 健康检测全部解析源（含 iframe：判活/停放/赌博/死链），并按结果排序
app.post('/api/check-parse-apis', async (req, res) => {
  try {
    const list = await checkParseApis((req.body && req.body.sample) || undefined);
    // 可用的排前面
    const rank = { ok: 0, unknown: 1, dead: 2, parked: 3, gambling: 4 };
    list.sort((a, b) => (rank[a.health] != null ? rank[a.health] : 9) - (rank[b.health] != null ? rank[b.health] : 9));
    list.forEach((a, i) => { a.priority = i + 1; });
    writeJson('parse_apis.json', { parseApis: list });
    res.json({ ok: true, parseApis: list, okCount: list.filter(a => a.health === 'ok').length });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// 流代理（绕 CORS / 带 Referer / 重写 m3u8 / 广告过滤）
app.get('/api/proxy', async (req, res) => {
  const url = String(req.query.url || '');
  const referer = req.query.referer ? String(req.query.referer) : '';
  const adFilter = req.query.adFilter === '1' || req.query.adFilter === 'true';
  if (!url) return res.status(400).send('no url');
  try {
    const headers = { 'User-Agent': UA };
    if (referer) headers['Referer'] = referer;
    if (req.headers.range) headers['Range'] = req.headers.range;

    const upstream = await fetch(url, { headers, redirect: 'follow' });
    const ct = upstream.headers.get('content-type') || '';
    const isM3u8 = /mpegurl|m3u8/i.test(ct) || /\.m3u8(\?|$)/i.test(url);

    if (isM3u8) {
      let text = await upstream.text();
      let removed = 0;
      if (adFilter) { const f = filterAdLines(text); text = f.text; removed = f.removed; }
      const base = new URL(url);
      const refParam = referer ? `&referer=${encodeURIComponent(referer)}` : '';
      const adParam = adFilter ? '&adFilter=1' : '';
      const lines = text.split('\n').map((line) => {
        const t = line.trim();
        if (t === '') return line;
        if (t.startsWith('#')) {
          return line.replace(/URI="([^"]+)"/g, (m, u) => {
            let abs; try { abs = new URL(u, base).href; } catch (e) { return m; }
            return `URI="/api/proxy?url=${encodeURIComponent(abs)}${refParam}${adParam}"`;
          });
        }
        let abs; try { abs = new URL(t, base).href; } catch (e) { return line; }
        return `/api/proxy?url=${encodeURIComponent(abs)}${refParam}${adParam}`;
      });
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.setHeader('Access-Control-Allow-Origin', '*');
      if (adFilter) res.setHeader('X-Ad-Filtered', String(removed));
      return res.end(lines.join('\n'));
    }

    res.status(upstream.status);
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
      const v = upstream.headers.get(h); if (v) res.setHeader(h, v);
    }
    if (!upstream.headers.get('content-type')) res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (!upstream.body) return res.end();
    Readable.fromWeb(upstream.body).pipe(res);
  } catch (e) {
    res.status(502).send('proxy error: ' + e.message);
  }
});

// ---------------- 官网搜索（无头浏览器抓官方结果）+ GitHub 同步 ----------------
let _officialBrowser = null;
async function getOfficialBrowser() {
  if (_officialBrowser) return _officialBrowser;
  let pw; try { pw = require('playwright'); } catch (e) { pw = require('playwright-core'); }
  const opts = { headless: true, args: ['--no-sandbox', '--disable-gpu', '--mute-audio'] };
  if (process.env.CHROME_PATH) opts.executablePath = process.env.CHROME_PATH;
  else { const p = findChromePath(); if (p) opts.executablePath = p; }
  _officialBrowser = await pw.chromium.launch(opts);
  return _officialBrowser;
}
const OFFICIAL_SEARCH = {
  bilibili: { tpl: 'https://search.bilibili.com/all?keyword={kw}', re: 'bilibili\\.com/video/BV[0-9A-Za-z]+' },
  mgtv: { tpl: 'https://so.mgtv.com/so?k={kw}', re: 'mgtv\\.com/(?:b|h)/\\d+(?:/\\d+)?\\.html' },
  tencent: { tpl: 'https://v.qq.com/x/search/?q={kw}', re: 'v\\.qq\\.com/x/cover/[^"\'\\s]+?\\.html' },
  iqiyi: { tpl: 'https://so.iqiyi.com/so/q_{kw}', re: '(?:www\\.)?iqiyi\\.com/v_[0-9A-Za-z]+?\\.html|iq\\.com/v_' },
  youku: { tpl: 'https://so.youku.com/search_video/q_{kw}', re: 'youku\\.com/v_show/id_[0-9A-Za-z=]+?\\.html' }
};
// 正片过滤：主类型 + 剔除花絮/新闻/片段等
const MAIN_TYPE_RE = /(电视剧|电影|综艺|动漫|纪录片|少儿|体育|知识)/;
const CLIP_RE = /(花絮|预告|片段|解说|解析|混剪|盘点|资讯|新闻|幕后|特辑|采访|抢先看|精彩看点|速看|揭秘|深度解读|合集|全集|一口气|看完|精讲|万字|彩蛋|Plus版|超前|专访|解读|影评|探析|纪事|背后|始末|原声|配乐|ost|点评|分析|番外|reaction|宣传片|片花|开机|发布会|获奖|票房|热搜|热议|大家还爱看|猜你喜欢|相关推荐|热门推荐|为你推荐|看过还看|\bcut\b)/i;
function curlPostJson(url, obj, referer) {
  return new Promise((resolve, reject) => {
    const args = ['-sL', '--max-time', '15', '-X', 'POST', '-H', 'Content-Type: application/json', '-H', 'Origin: https://v.qq.com', '-A', UA];
    if (referer) args.push('-H', 'Referer: ' + referer);
    args.push('--data-binary', JSON.stringify(obj), url);
    execFile('curl', args, { maxBuffer: 24 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
      if (stdout && stdout.length) return resolve(stdout);
      if (err) return reject(err);
      resolve(stdout || '');
    });
  });
}
// 腾讯视频官方搜索接口（POST JSON），返回官方"封面+剧集"播放页 URL
async function tencentSearch(kw) {
  const body = {
    version: '26022601', clientType: 1, filterValue: '', uuid: '00000000-0000-0000-0000-000000000000', retry: 0,
    query: kw, pagenum: 0, isPrefetch: false, pagesize: 30, queryFrom: 0, searchDatakey: '', transInfo: '', isneedQc: true, preQid: '', adClientInfo: '',
    extraInfo: { isNewMarkLabel: '1', multi_terminal_pc: '1', themeType: '1', sugRelatedIds: '{}', appVersion: '', frontVersion: '26120311' },
    featureList: ['DEFAULT_FEFEATURE', 'PC_SHORT_VIDEOS_WATERFALL', 'PC_WANT_EPISODE_V2', 'PC_WANT_EPISODE', 'RECOMMEND_AI_QUERY']
  };
  const txt = await curlPostJson('https://pbaccess.video.qq.com/trpc.videosearch.mobile_search.MultiTerminalSearch/MbSearch?vversion_platform=2', body, 'https://v.qq.com/');
  const j = JSON.parse(txt);
  // 合并 normalList 与 areaBoxList（合集卡带完整剧集列表，别漏）
  const nl = (j.data && j.data.normalList && j.data.normalList.itemList) || [];
  const boxes = (j.data && j.data.areaBoxList) || [];
  const seenDoc = new Set(); const il = [];
  for (const box of [{ itemList: nl }, ...boxes]) {
    (box.itemList || []).forEach(it => { const id = it.doc && it.doc.id; if (!id || seenDoc.has(id)) return; seenDoc.add(id); il.push(it); });
  }
  const out = []; const seen = new Set(); const seenTitle = new Set();
  for (const it of il) {
    const vi = it.videoInfo || {}; const doc = it.doc || {};
    if (!doc.id || doc.id === 'MainNeed') continue;
    const es = (vi.episodeSites || []).find(x => x && x.episodeInfoList && x.episodeInfoList.length) || {};
    const ep = (es.episodeInfoList || [])[0] || {};
    const typeName = String(vi.typeName || '');
    const eps = Number(es.totalEpisode || 0);
    const title = String(vi.title || '').replace(/<[^>]+>/g, '').trim();
    if (!title) continue;
    const mainType = MAIN_TYPE_RE.test(typeName);
    const coreKw = coreTitle(kw), coreT = coreTitle(title);
    const exactMain = coreT === coreKw;
    const mainCard = mainType && coreKw.length >= 2 && coreT.indexOf(coreKw) >= 0 && String(title).length <= Math.max(6, coreKw.length + 2);
    const epPattern = /^第\s*\d+\s*期/.test(title);
    const typeOk = !typeName || mainType;
    const titleOk = String(title).length <= Math.max(8, kw.length + 4);
    const vd = vi.videoDoc || {};
    const durMinNum = vd.timeLong ? Math.round(vd.timeLong / 60) : 0;
    const isExternal = /外站/.test(String(vi.subTitle || '')) || /外站/.test(String(es.showName || ''));
    const keep = (eps > 0 && typeOk && titleOk) || mainCard || (mainType && epPattern);
    if (!keep) continue;
    if (CLIP_RE.test(title) && !epPattern) continue;
    // 无剧集列表：只认片名主卡（电影卡 eps=0/dur=0）或第X期；《片名》+副标题的解说一律剔除
    if (eps === 0) {
      if (isExternal) continue;
      if (!mainCard && !epPattern) continue;
      if (!epPattern && durMinNum > 0 && durMinNum < 20) continue; // 20分钟以下的单条=短片/片段
    }
    let url = ep.url || '';
    if (!url) url = (doc.dataType === 1) ? ('https://v.qq.com/x/page/' + doc.id + '.html') : ('https://v.qq.com/x/cover/' + doc.id + '.html');
    if (!url || seen.has(url)) continue; seen.add(url);
    if (seenTitle.has(title)) continue; seenTitle.add(title);
    const durMin = durMinNum ? durMinNum + '分钟' : '';
    const remarks = [vi.year, durMin, es.showName || '', vi.subTitle || ''].filter(Boolean).join(' · ').slice(0, 40);
    const epsArr = (es.episodeInfoList || []).map((e, i) => ({ name: String(e.title || '').replace(/<[^>]+>/g, '') || ('第' + (i + 1) + '集'), url: e.url, index: i })).filter(e => e.url);
    out.push({ title, url, episodes: epsArr, cid: doc.id, official: true, platform: 'tencent', platformName: '腾讯视频', sourceName: '腾讯视频', cover: vi.imgUrl || '', remarks });
  }
  return out;
}
// 腾讯专辑完整选集：PageServer/GetPageData 的 vsite_episode_list（page_size=100 一页拿全）
async function tencentAlbumEpisodes(cid, vid) {
  if (!cid) return [];
  const url = 'https://pbaccess.video.qq.com/trpc.universal_backend_service.page_server_rpc.PageServer/GetPageData?video_appid=3000010&vplatform=2&vversion_name=8.2.95';
  const body = {
    page_params: {
      req_from: 'web_vsite', page_id: 'vsite_episode_list', page_type: 'detail_operation', id_type: '1',
      page_size: '100', cid, vid: '', lid: '', page_num: '0', page_context: '',
      detail_page_type: '1', req_type: '6', req_from_second_type: '', year: '', tab_type: '', chapter_name: '', is_nocopyright: 'false'
    },
    has_cache: 1
  };
  const txt = await curlPostJson(url, body, 'https://v.qq.com/x/cover/' + cid + '.html');
  const j = JSON.parse(txt.replace(/^\uFEFF/, ''));
  const mld = (j.data && j.data.module_list_datas) || [];
  const mod = mld[0] && mld[0].module_datas && mld[0].module_datas[0];
  const items = (mod && mod.item_data_lists && mod.item_data_lists.item_datas) || [];
  return items.map((it, i) => {
    const p = it.item_params || {};
    const v = String(p.vid || it.item_id || '');
    return { name: String(p.title || '').replace(/<[^>]+>/g, '').trim(), url: 'https://v.qq.com/x/cover/' + cid + '/' + v + '.html', index: i };
  }).filter(e => e.name && /^[0-9a-z]{8,}$/i.test(e.url.split('/').pop().replace('.html', '')));
}
// 优酷官方搜索接口（GET JSON），返回 v.youku.com/v_show/id_*.html
async function youkuSearch(kw) {
  const url = 'https://search.youku.com/api/search?keyword=' + encodeURIComponent(kw) + '&page=1';
  const txt = await fetchText(url, 'https://so.youku.com/', 12000, 1);
  const j = JSON.parse(txt.replace(/^\uFEFF/, ''));
  const rows = []; const seen = new Set(); const seenTitle = new Set();
  const walk = (ns) => {
    (ns || []).forEach(n => {
      const d = n.data || {};
      const title = (d.titleDTO && d.titleDTO.displayName) || '';
      const cands = [
        d.leftButtonDTO && d.leftButtonDTO.action && d.leftButtonDTO.action.value,
        d.rightButtonDTO && d.rightButtonDTO.action && d.rightButtonDTO.action.value,
        d.action && d.action.value
      ].filter(Boolean);
      const u = cands.find(x => /v\.youku\.com\/v_show\/id_[A-Za-z0-9=]+\.html/.test(String(x)));
      const feature = String(d.feature || '');
      const eps = Number(d.episodeTotal || 0);
      if (title && u && !seen.has(u) && eps > 0 && !CLIP_RE.test(title) && !seenTitle.has(title)) {
        seen.add(u); seenTitle.add(title);
        rows.push({ title, url: u, official: true, platform: 'youku', platformName: '优酷', sourceName: '优酷', cover: d.thumbUrl || '', remarks: feature.slice(0, 40) });
      }
      if (n.nodes) walk(n.nodes);
    });
  };
  walk(j.originNodes);
  return rows.slice(0, 20);
}
// 爱奇艺官方搜索接口（GET JSON），只取 iqiyi 自家的 v_*.html
async function iqiyiSearch(kw) {
  const url = 'https://mesh.if.iqiyi.com/portal/lw/search/homePageV3?key=' + encodeURIComponent(kw) + '&current_page=1&mode=1&source=location&dataType=&labelType=&suggest=&pcv=17.121.27187&version=17.121.27187';
  const txt = await fetchText(url, 'https://so.iqiyi.com/', 12000, 1);
  const j = JSON.parse(txt.replace(/^\uFEFF/, ''));
  const ts = (j.data && j.data.templates) || [];
  const out = []; const seen = new Set(); const seenTitle = new Set();
  for (const t of ts) {
    const ai = t.albumInfo || {}; if (!ai.title) continue;
    const channel = String(ai.channel || '');
    const multi = (ai.videos || []).length > 1;
    const nearMain = String(ai.title || '').indexOf(kw) >= 0 || (coreTitle(kw).length >= 2 && coreTitle(ai.title).indexOf(coreTitle(kw)) >= 0);
    const mainOk = nearMain && String(ai.title || '').length <= Math.max(8, kw.length + 6) && (MAIN_TYPE_RE.test(channel) || multi);
    let u = '';
    const pu = String(ai.pageUrl || '');
    if (/^https:\/\/www\.iqiyi\.com\/v_[A-Za-z0-9]+\.html/.test(pu)) u = pu.split('?')[0];
    else { const v = (ai.videos || []).find(x => x && /^https:\/\/www\.iqiyi\.com\/v_/.test(String(x.pageUrl || ''))); if (v) u = String(v.pageUrl).split('?')[0]; }
    // 主条目没有 pageUrl 时，用 qipuId 查官方 playervideoinfo 的 vu
    if (!u && mainOk && ai.qipuId) {
      try {
        const infoTxt = await fetchText('https://pcw-api.iqiyi.com/video/video/playervideoinfo?tvid=' + encodeURIComponent(ai.qipuId), 'https://www.iqiyi.com/', 10000, 1);
        const info = JSON.parse(infoTxt.replace(/^\uFEFF/, ''));
        const vu = info && info.data && info.data.vu;
        if (vu && /\/v_[A-Za-z0-9]+/.test(vu)) u = String(vu).replace(/^http:/, 'https:').split('?')[0];
      } catch (e) { }
    }
    let external = false;
    // 仍无 URL 时兜底跳官网搜索页，避免整条丢失
    if (!u && mainOk && !CLIP_RE.test(ai.title)) { u = 'https://so.iqiyi.com/so/q_' + encodeURIComponent(ai.title); external = true; }
    if (!u || seen.has(u)) continue;
    if (!mainOk) continue;
    if (CLIP_RE.test(ai.title)) continue;
    if (seenTitle.has(ai.title)) continue;
    seen.add(u); seenTitle.add(ai.title);
    const yearTxt = (ai.year && typeof ai.year === 'object') ? (ai.year.value || ai.year.title || '') : (ai.year || '');
    out.push({ title: ai.title, url: u, official: true, external, platform: 'iqiyi', platformName: '爱奇艺', sourceName: '爱奇艺', cover: ai.img || '', remarks: [yearTxt].filter(Boolean).join(' · ').slice(0, 40) });
  }
  return out.slice(0, 20);
}
// B站官方搜索：all/v2 同时返回 media_ft/media_bangumi 正片与 UGC 视频
async function bilibiliSearch(kw) {
  const url = 'https://api.bilibili.com/x/web-interface/search/all/v2?keyword=' + encodeURIComponent(kw);
  const txt = await fetchText(url, 'https://search.bilibili.com/', 12000, 1);
  const j = JSON.parse(txt.replace(/^\uFEFF/, ''));
  const sections = (j.data && j.data.result) || [];
  const out = []; const seen = new Set();
  for (const sec of sections) {
    const type = sec.result_type || '';
    const arr = Array.isArray(sec.data) ? sec.data : [];
    for (const o of arr) {
      const title = String(o.title || o.org_title || '').replace(/<[^>]+>/g, '').trim();
      if (!title) continue;
      let u = type === 'video'
        ? 'https://www.bilibili.com/video/' + (o.bvid || '') + '/'
        : String(o.url || o.goto_url || '').replace(/^http:/, 'https:');
      if (!u || seen.has(u)) continue;
      if (type === 'video' && CLIP_RE.test(title)) continue;
      seen.add(u);
      out.push({ title, url: u, official: true, platform: 'bilibili', platformName: 'B站', sourceName: 'B站', cover: o.cover || o.pic || '', remarks: type === 'video' ? 'B站视频' : 'B站正片' });
    }
  }
  return out.slice(0, 30);
}
function startsWithKw(t, kw) {
  const s = String(t || '').replace(/^[\s\[\(【（《「『"'“”]+/, '');
  return s.indexOf(kw) === 0;
}
// 包含匹配：支持用片名片段搜索（如"龙餐厅"命中"欢迎来龙餐馆"）
function containsKw(t, kw) {
  const s = String(t || '');
  return kw && s.indexOf(kw) >= 0;
}
// 标题归一：去掉季/第/数字/标点，用于"密室大逃脱 第八季"≈"密室大逃脱8"
function coreTitle(t) {
  return String(t || '').replace(/<[^>]+>/g, '').replace(/[《》「」【】\[\]()（）]/g, '').replace(/\s+/g, '')
    .replace(/第[一二三四五六七八九十百零]+季/g, '').replace(/[第季期]/g, '')
    .replace(/[0-9０-９]+/g, '').replace(/[一二三四五六七八九十百零]+/g, '');
}
function findChromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  if (process.platform !== 'win32') return '';
  const cands = [
    'C:/Users/Harley/AppData/Local/ms-playwright/chromium-1255/chrome-win64/chrome.exe',
    (process.env.PROGRAMFILES || '') + '/Google/Chrome/Application/chrome.exe',
    (process.env['PROGRAMFILES(X86)'] || '') + '/Google/Chrome/Application/chrome.exe',
    (process.env.LOCALAPPDATA || '') + '/Google/Chrome/Application/chrome.exe',
    (process.env['PROGRAMFILES(X86)'] || '') + '/Microsoft/Edge/Application/msedge.exe',
    (process.env.PROGRAMFILES || '') + '/Microsoft/Edge/Application/msedge.exe'
  ];
  return cands.find(f => { try { return f && fs.existsSync(f); } catch (e) { return false; } }) || '';
}
function dumpDom(url) {
  return new Promise((resolve, reject) => {
    const exe = findChromePath();
    if (!exe) return reject(new Error('未找到 Chrome/Edge'));
    const udd = path.join(BASE, 'tmp', 'chrome-profile');
    try { fs.mkdirSync(udd, { recursive: true }); } catch (e) { }
    execFile(exe, ['--headless=new', '--disable-gpu', '--no-sandbox', '--mute-audio', '--no-first-run', '--user-data-dir=' + udd, '--virtual-time-budget=9000', '--dump-dom', url], { maxBuffer: 32 * 1024 * 1024, timeout: 30000, windowsHide: true }, (err, stdout) => err ? reject(err) : resolve(String(stdout || '')));
  });
}
async function domSearch(plat, kw) {
  const cfg = OFFICIAL_SEARCH[plat]; if (!cfg) return [];
  const pageUrl = cfg.tpl.replace('{kw}', encodeURIComponent(kw));
  const html = await dumpDom(pageUrl);
  const $ = cheerio.load(html); const re = new RegExp(cfg.re); const best = {};
  $('a[href]').each((i, a) => {
    let h = $(a).attr('href') || '';
    try { h = new URL(h, pageUrl).href; } catch (e) { }
    if (h.startsWith('//')) h = 'https:' + h;
    const bv = h.match(/bilibili\.com\/video\/(BV[0-9A-Za-z]+)/);
    if (bv) h = 'https://www.bilibili.com/video/' + bv[1] + '/'; else h = h.split('?')[0].split('#')[0];
    if (!re.test(h)) return;
    const im = $(a).find('img').first();
    let cover = im.attr('src') || im.attr('data-src') || '';
    if (cover.startsWith('//')) cover = 'https:' + cover;
    if (!best[h]) best[h] = { title: '', score: -1, cover: '' };
    let t = ($(a).attr('title') || '').trim(); let sc = t ? 3 : 0;
    if (!t) { t = (im.attr('alt') || '').trim(); if (t) sc = 2; }
    if (!t) { t = $(a).text().trim(); if (t) sc = 1; }
    if (sc > best[h].score) { best[h].title = t.slice(0, 60); best[h].score = sc; }
    if (!best[h].cover && cover) best[h].cover = cover;
  });
  return Object.keys(best).slice(0, 40).map(u => ({ title: best[u].title, url: u, cover: best[u].cover }));
}
async function officialSearch(kw, platform) {
  const plats = platform && platform !== 'auto' ? [platform] : ['bilibili', 'mgtv', 'tencent', 'youku', 'iqiyi'];
  let out = [];
  if (plats.includes('tencent')) { try { out = out.concat(await tencentSearch(kw)); } catch (e) { logLine('腾讯搜索失败: ' + e.message); } }
  if (plats.includes('youku')) { try { out = out.concat(await youkuSearch(kw)); } catch (e) { logLine('优酷搜索失败: ' + e.message); } }
  if (plats.includes('iqiyi')) { try { out = out.concat(await iqiyiSearch(kw)); } catch (e) { logLine('爱奇艺搜索失败: ' + e.message); } }
  if (plats.includes('bilibili')) { try { out = out.concat(await bilibiliSearch(kw)); } catch (e) { logLine('B站搜索失败: ' + e.message); } }
  // 错别字容错：餐厅↔餐馆（常把"龙餐馆"打成"龙餐厅"），只补腾讯/爱奇艺快接口
  const variants = [];
  if (/餐厅/.test(kw)) variants.push(kw.replace(/餐厅/g, '餐馆'));
  else if (/餐馆/.test(kw)) variants.push(kw.replace(/餐馆/g, '餐厅'));
  for (const v of variants) {
    if (plats.includes('tencent')) { try { out = out.concat(await tencentSearch(v)); } catch (e) { } }
    if (plats.includes('iqiyi')) { try { out = out.concat(await iqiyiSearch(v)); } catch (e) { } }
  }
  const headlessPlats = plats.filter(p => p !== 'tencent' && p !== 'youku' && p !== 'iqiyi' && p !== 'bilibili');
  if (headlessPlats.length) {
    let ctx = null;
    try { const b = await getOfficialBrowser(); ctx = await b.newContext({ viewport: { width: 1366, height: 900 }, userAgent: UA }); }
    catch (e) { logLine('无头浏览器不可用，改用 dump-dom: ' + (e && e.message)); }
    const one = async (plat) => {
      const cfg = OFFICIAL_SEARCH[plat]; if (!cfg) return [];
      const items = []; let page = null; let found = [];
      try {
        if (ctx) {
        page = await ctx.newPage();
        await page.goto(cfg.tpl.replace('{kw}', encodeURIComponent(kw)), { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => { });
        await page.waitForTimeout(4500);
        for (let i = 0; i < 3; i++) { await page.mouse.wheel(0, 2000).catch(() => { }); await page.waitForTimeout(1000); }
        const evalJs = `(function(){var re=new RegExp(${JSON.stringify(cfg.re)});var best={};document.querySelectorAll('a[href]').forEach(function(a){var h=a.href||'';if(h.indexOf('//')===0)h='https:'+h;var bv=h.match(/bilibili\\.com\\/video\\/(BV[0-9A-Za-z]+)/);if(bv)h='https://www.bilibili.com/video/'+bv[1]+'/';else h=h.split('?')[0].split('#')[0];if(!re.test(h))return;var im=a.querySelector('img');var cover=im?(im.currentSrc||im.src||im.getAttribute('data-src')||''):'';if(cover.indexOf('//')===0)cover='https:'+cover;if(!best[h])best[h]={title:'',score:-1,cover:''};var t=(a.getAttribute('title')||'').trim();var sc=t?3:0;if(!t){t=im&&im.alt?im.alt.trim():'';if(t)sc=2}if(!t){t=(a.textContent||'').trim();if(t)sc=1}if(sc>best[h].score){best[h].title=t.slice(0,60);best[h].score=sc}if(!best[h].cover&&cover)best[h].cover=cover});return Object.keys(best).slice(0,40).map(function(u){return {title:best[u].title,url:u,cover:best[u].cover}})})()`;
        found = await page.evaluate(evalJs).catch(() => []);
        } else {
          found = await domSearch(plat, kw);
        }
        if (plat === 'mgtv') {
          // 芒果：/h/{showId} 节目页 + /b/{showId}/{vid} 剧集页，按 showId 聚合成"节目 + 选集"
          const showNames = {}; const groups = {};
          found.forEach(f => {
            const u = f.url || ''; let m;
            if ((m = u.match(/mgtv\.com\/h\/(\d+)\.html/))) { if (!showNames[m[1]] && f.title) showNames[m[1]] = String(f.title).trim(); }
            if ((m = u.match(/mgtv\.com\/b\/(\d+)\/(\d+)\.html/))) {
              const sid = m[1];
              (groups[sid] = groups[sid] || []).push({ name: String(f.title || '').replace(/^\s*\d{4}-\d{2}-\d{2}\s*/, '').trim(), url: u, cover: f.cover || '' });
            }
          });
          Object.keys(groups).forEach(sid => {
            const seenU = new Set(); const eps = [];
            groups[sid].forEach(e => {
              if (!e.name) return;
              if (/(Plus版|超前彩蛋|彩蛋|花絮|预告|幕后|特辑|采访|宣传片)/.test(e.name)) return;
              if (seenU.has(e.url)) return; seenU.add(e.url); eps.push(e);
            });
            if (!eps.length) return;
            let title = showNames[sid] || '';
            if (!title || /^芒果TV剧集/.test(title)) title = kw; // 芒果列表标题是占位，用片名
            items.push({
              title, url: eps[0].url,
              episodes: eps.map((e, i) => ({ name: e.name || ('第' + (i + 1) + '集'), url: e.url, index: i })),
              cover: groups[sid][0].cover || '', official: true, platform: 'mgtv', platformName: '芒果TV', sourceName: '芒果TV'
            });
          });
        } else {
          const strict = plat === 'bilibili';
          found.filter(f => (!strict || (containsKw(f.title, kw) && String(f.title || '').length <= Math.max(10, kw.length + 4))) && !CLIP_RE.test(f.title || '')).forEach(f => {
          let t = f.title || kw;
          if (plat === 'mgtv' && /^芒果TV剧集/.test(t)) t = kw; // 芒果列表标题是占位，用片名
          items.push({ title: t, url: f.url.split('?')[0], cover: f.cover || '', official: true, platform: plat, platformName: platformName(plat), sourceName: platformName(plat) });
        });
        }
      } catch (e) { logLine('无头搜索失败(' + plat + '): ' + (e && e.message)); }
      if (page) await page.close().catch(() => { });
      return items;
    };
    for (const p of headlessPlats) { out = out.concat(await one(p)); }
    if (ctx) await ctx.close().catch(() => { });
  }
  const seenU = new Set();
  out = out.filter(x => x && x.url && !seenU.has(x.url) && (seenU.add(x.url), true));
  return out;
}
app.get('/api/album-episodes', async (req, res) => {
  try {
    const platform = String(req.query.platform || '');
    if (platform !== 'tencent') return res.json({ episodes: [] });
    const episodes = await tencentAlbumEpisodes(String(req.query.cid || ''), String(req.query.vid || ''));
    res.json({ episodes });
  } catch (e) { res.json({ episodes: [], error: e.message }); }
});
app.post('/api/official-search', async (req, res) => {
  const kw = String((req.body && req.body.keyword) || '').trim();
  const platform = (req.body && req.body.platform) || 'auto';
  if (!kw) return res.json({ items: [] });
  try { const items = await officialSearch(kw, platform); res.json({ items, platform }); }
  catch (e) { res.json({ items: [], error: e.message }); }
});

function getGhSync() { return readJson('gh_sync.json', { url: '' }); }
app.get('/api/gh-sync', (req, res) => res.json(getGhSync()));
app.post('/api/gh-sync', (req, res) => { const url = String((req.body && req.body.url) || '').trim(); writeJson('gh_sync.json', { url }); res.json({ ok: true, url }); });

// 解析 GitHub 地址：支持仓库根地址 / tree / blob / raw / jsdelivr / owner/repo
function ghTargets(raw) {
  let u = String(raw || '').trim();
  if (!u) return null;
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(u)) u = 'https://github.com/' + u;
  let m;
  if ((m = u.match(/^https?:\/\/github\.com\/([^\/]+)\/([^\/]+)\/blob\/([^\/]+)\/(.+)$/))) {
    return { owner: m[1], repo: m[2], path: m[4], branches: [m[3]] };
  }
  if ((m = u.match(/^https?:\/\/github\.com\/([^\/]+)\/([^\/]+)\/tree\/([^\/]+)(?:\/(.*))?$/))) {
    const sub = (m[4] || '').replace(/\/$/, '');
    return { owner: m[1], repo: m[2], path: (sub ? sub + '/' : '') + 'data/verified.json', branches: [m[3]] };
  }
  if ((m = u.match(/^https?:\/\/github\.com\/([^\/]+)\/([^\/]+)\/?$/))) {
    return { owner: m[1], repo: m[2], path: 'data/verified.json', branches: ['main', 'master'] };
  }
  if ((m = u.match(/^https?:\/\/raw\.githubusercontent\.com\/([^\/]+)\/([^\/]+)\/([^\/]+)\/(.+)$/))) {
    return { owner: m[1], repo: m[2], path: m[4], branches: [m[3]] };
  }
  if ((m = u.match(/^https?:\/\/cdn\.jsdelivr\.net\/gh\/([^\/]+)\/([^\/]+)@([^\/]+)\/(.+)$/))) {
    return { owner: m[1], repo: m[2], path: m[4], branches: [m[3]] };
  }
  if (/^https?:\/\//.test(u)) return { direct: u };
  return { direct: u };
}
function ghUrlCandidates(t) {
  if (!t) return [];
  if (t.direct) return /\/$/.test(t.direct) ? [t.direct + 'data/verified.json'] : [t.direct];
  const out = [];
  for (const b of t.branches) {
    // raw 优先；jsDelivr 的 @main 有缓存，放后面并加时间戳破缓存
    out.push(`https://raw.githubusercontent.com/${t.owner}/${t.repo}/${b}/${t.path}`);
    out.push(`https://cdn.jsdelivr.net/gh/${t.owner}/${t.repo}@${b}/${t.path}?t=${Date.now()}`);
  }
  return out;
}
async function fetchFirstJson(urls) {
  let lastErr;
  for (const u of urls) {
    try {
      const txt = await fetchText(u, undefined, 15000, 1);
      return { data: JSON.parse(txt.replace(/^\uFEFF/, '')), url: u };
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('无法获取 JSON');
}
async function syncGithubVerified(url) {
  const u = url || getGhSync().url;
  if (!u) throw new Error('未配置 GitHub 同步地址（填仓库地址或 verified.json 直链）');
  const t = ghTargets(u);
  const verified = await fetchFirstJson(ghUrlCandidates(t));
  const data = verified.data;
  // 仓库模式：同时拉取完整解析源清单 data/parse_apis.json
  let remoteApis = [];
  try {
    const pp = t.direct ? (t.direct.endsWith('verified.json') ? t.direct.replace(/verified\.json$/, 'parse_apis.json') : '') : t.path.replace(/verified\.json$/, 'parse_apis.json');
    if (pp) {
      const cands = t.direct ? [pp] : ghUrlCandidates({ ...t, path: pp });
      const pd = await fetchFirstJson(cands);
      remoteApis = (pd.data && pd.data.parseApis) || [];
    }
  } catch (e) { }
  const apis = (readJson('parse_apis.json', { parseApis: [] }).parseApis) || [];
  const byUrl = new Map(apis.map(a => [a.url, a]));
  let updated = 0, added = 0;
  for (const r of remoteApis) {
    if (!r.url) continue; const ex = byUrl.get(r.url);
    if (ex) {
      for (const k of ['name', 'type', 'enabled', 'platforms']) {
        if (r[k] !== undefined && JSON.stringify(ex[k]) !== JSON.stringify(r[k])) { ex[k] = r[k]; updated++; }
      }
      ex.lastSync = Date.now();
    } else {
      apis.push({ id: r.id || ('gh_' + Date.now() + '_' + added), name: r.name || 'gh', type: r.type || 'iframe', url: r.url, enabled: r.enabled !== false, verified: !!r.verified, platforms: r.platforms || [], lastSync: Date.now() });
      added++;
    }
  }
  const results = data.results || data.parseApis || [];
  for (const r of results) {
    if (!r.url) continue; const ex = byUrl.get(r.url);
    if (ex) { if (!!ex.verified !== !!r.verified) { ex.verified = !!r.verified; updated++; } ex.lastSync = Date.now(); }
    else {
      apis.push({ id: 'gh_' + Date.now() + '_' + added, name: r.name || 'gh', type: r.type || 'iframe', url: r.url, enabled: true, verified: !!r.verified, platforms: [], lastSync: Date.now() });
      added++;
    }
  }
  // 只保留 verified 接口，未验证的旧条目/远端条目全部剔除
  const verifiedOnly = apis.filter(a => a.verified).map(a => ({ ...a, enabled: true }));
  verifiedOnly.sort((a, b) => (b.verified ? 1 : 0) - (a.verified ? 1 : 0)); verifiedOnly.forEach((a, i) => { a.priority = i + 1; });
  writeJson('parse_apis.json', { parseApis: verifiedOnly });
  writeJson('gh_sync.json', { url: u, lastSync: Date.now() });
  logLine(`从 GitHub 同步解析源(${verified.url})：更新 ${updated}，新增 ${added}，仅保留 ${verifiedOnly.length} 个 verified`);
  return { ok: true, updated, added, total: verifiedOnly.length, verified: verifiedOnly.length, source: verified.url };
}
app.post('/api/sync-from-github', async (req, res) => {
  try { const url = (req.body && req.body.url) || getGhSync().url; res.json(await syncGithubVerified(url)); }
  catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.listen(PORT, HOST, () => {
  console.log(`TVStreamWeb running: http://127.0.0.1:${PORT}`);
  if (IS_PKG && !process.env.TVSTREAM_NO_OPEN) {
    setTimeout(() => { try { require('child_process').exec(`cmd /c start "" http://127.0.0.1:${PORT}`); } catch (e) { } }, 800);
  }
  startScheduler();
  logLine(`服务启动，端口 ${PORT}`);
  // 首次启动若无健康数据，后台跑一次健康检测（不阻塞服务）
  const apis0 = (readJson('parse_apis.json', { parseApis: [] }).parseApis) || [];
  if (apis0.some(a => a.type !== 'json' && a.type !== 'regex' && !a.health)) {
    setTimeout(() => { checkParseApis().catch(() => { }); }, 3000);
  }
  // 若配置了 GitHub 结果地址：启动时和每 12 小时自动拉取"实测可播"清单
  if (getGhSync().url) {
    setTimeout(() => { syncGithubVerified().catch(e => logLine('启动同步失败: ' + e.message)); }, 5000);
    setInterval(() => { syncGithubVerified().catch(() => { }); }, 12 * 3600 * 1000);
  }
});
