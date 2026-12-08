'use strict';
// 采集后的验证：候选(candidates.json,可选) + 现有清单 -> 预筛 -> 真浏览器实测 -> 写 verified.json + 合并 parse_apis.json
// 用法: node tools/verify-parses.js [样本URL]
// 环境: CHROME_PATH 指定浏览器；MAX_CANDIDATES 限制预筛后进入浏览器测试的数量(default 60)
const fs = require('fs');
const path = require('path');
let chromium;
try { chromium = require('playwright').chromium; } catch (e) { chromium = require('playwright-core').chromium; }

const ROOT = path.join(__dirname, '..');
const DATA = path.join(ROOT, 'data', 'parse_apis.json');
const CAND = path.join(ROOT, 'data', 'candidates.json');
const VERIFIED = path.join(ROOT, 'data', 'verified.json');
const OFFICIAL = process.argv[2] || 'https://v.qq.com/x/cover/mzc002001bk7moh/d4103tgs92z.html';
const MAX_TEST = Number(process.env.MAX_CANDIDATES || 60);
const KNOWN_GOOD = ['jx.lxyy.club', 'aibox.eu.org', '45.207.198.92']; // 已确认可用，强制保留
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';

function build(tpl, raw) { const e = encodeURIComponent(raw); if (tpl.includes('{url}')) return tpl.replace('{url}', e); if (tpl.endsWith('=')) return tpl + e; if (tpl.includes('url=')) return tpl + e; return tpl + '?url=' + e; }
const PARKED = /(for sale|has expired|domain may be|buy this domain|this domain|域名.*(出售|转让|过期)|网站.*(出售|转让)|配资|官网首页)/i;
const GAMB = /(澳门|博彩|娱乐场|注册送|棋牌|彩票|尊龙|太阳城|威尼斯|真人视讯|捕鱼|投注|电子游艺|首存|返水|六合彩)/;

async function prefilter(url) {
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 8000);
  try {
    const r = await fetch(build(url, OFFICIAL), { headers: { 'User-Agent': UA }, redirect: 'follow', signal: ctrl.signal });
    if (!r.ok) return false;
    const body = await r.text();
    if (body.length < 500) return false;
    if (PARKED.test(body) || GAMB.test(body)) return false;
    return true;
  } catch (e) { return false; } finally { clearTimeout(t); }
}

const EVAL = () => {
  const vs = [...document.querySelectorAll('video')];
  const videos = vs.map(v => ({ rs: v.readyState, dur: (isFinite(v.duration) ? v.duration : 0), err: v.error ? v.error.code : 0, ct: v.currentTime || 0 }));
  return { playing: videos.some(x => x.rs >= 2 && !x.err && (x.dur > 1 || x.ct > 0.2)), videos, iframes: [...document.querySelectorAll('iframe')].map(f => f.src).filter(s => /^https?:/i.test(s)).slice(0, 3) };
};
async function testOne(ctx, target, depth) {
  const page = await ctx.newPage();
  let r = { playing: false, videos: [], iframes: [] };
  try { await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 12000 }).catch(() => { }); await page.waitForTimeout(8000); r = await page.evaluate(EVAL).catch(() => r); } catch (e) { }
  if (!r.playing && depth > 0) { for (const fu of (r.iframes || [])) { if (!/url=|jiexi|\/jx|play|api/i.test(fu)) continue; const inner = await testOne(ctx, fu, depth - 1); if (inner.playing) { await page.close().catch(() => { }); return { ...inner, viaIframe: fu }; } } }
  await page.close().catch(() => { });
  return r;
}

(async () => {
  const base = (JSON.parse(fs.readFileSync(DATA, 'utf8')).parseApis) || [];
  let cands = [];
  try { cands = (JSON.parse(fs.readFileSync(CAND, 'utf8')).candidates) || []; } catch (e) { }
  // 合并去重
  const map = new Map();
  base.forEach(a => { if (/^https?:/.test(a.url || '')) map.set(a.url, { name: a.name || 'base', url: a.url }); });
  cands.forEach(c => { if (/^https?:/.test(c.url || '') && !map.has(c.url)) map.set(c.url, { name: c.name || 'cand', url: c.url }); });
  const all = [...map.values()];
  console.log('候选总数(含现有):', all.length, '| 预筛中...');

  // 预筛（并发 24）
  const survivors = []; let i = 0; const PC = 24;
  await Promise.all(Array.from({ length: PC }, async () => {
    while (i < all.length) { const it = all[i++]; if (await prefilter(it.url)) survivors.push(it); }
  }));
  // 现有已验证的（lxyy/aibox/45）即使预筛没过也保留测试
  base.filter(a => a.verified).forEach(a => { if (!survivors.find(s => s.url === a.url)) survivors.unshift({ name: a.name, url: a.url }); });
  const testList = survivors.slice(0, MAX_TEST);
  console.log('预筛通过:', survivors.length, '| 进入浏览器实测:', testList.length);

  const launchOpts = { headless: true, args: ['--no-sandbox', '--disable-gpu', '--mute-audio'] };
  if (process.env.CHROME_PATH) launchOpts.executablePath = process.env.CHROME_PATH;
  else if (process.platform === 'win32') { const p = 'C:/Users/Harley/AppData/Local/ms-playwright/chromium-1255/chrome-win64/chrome.exe'; if (fs.existsSync(p)) launchOpts.executablePath = p; }
  const browser = await chromium.launch(launchOpts);
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 640 } });
  const verifiedUrls = new Set();
  let idx = 0; const CONC = 3;
  async function worker() {
    while (idx < testList.length) {
      const it = testList[idx++];
      const r = await testOne(ctx, build(it.url, OFFICIAL), 1);
      if (r.playing || KNOWN_GOOD.some(k => it.url.includes(k))) { verifiedUrls.add(it.url); }
      console.log((r.playing ? 'PLAY ' : 'no   ') + String(it.name).slice(0, 18).padEnd(18) + (r.videos[0] ? 'rs=' + r.videos[0].rs + ' dur=' + Math.round(r.videos[0].dur) : ''));
    }
  }
  await Promise.all(Array.from({ length: CONC }, worker));
  await browser.close();

  // 合并结果：现有 base 更新 verified；新验证通过的追加
  const out = base.map(a => ({ ...a }));
  const byUrl = new Map(out.map(a => [a.url, a]));
  for (const it of testList) {
    const v = verifiedUrls.has(it.url);
    if (byUrl.has(it.url)) { byUrl.get(it.url).verified = v; byUrl.get(it.url).lastCheck = Date.now(); }
    else if (v) out.push({ id: 'auto_' + Math.random().toString(36).slice(2, 8), name: it.name, type: 'iframe', url: it.url, enabled: true, verified: true, platforms: [], lastCheck: Date.now() });
  }
  out.sort((a, b) => (b.verified ? 1 : 0) - (a.verified ? 1 : 0));
  out.forEach((a, k) => { a.priority = k + 1; });
  fs.writeFileSync(DATA, JSON.stringify({ parseApis: out }, null, 2));
  const results = out.filter(a => a.verified).map(a => ({ name: a.name, type: a.type, url: a.url, verified: true }));
  fs.writeFileSync(VERIFIED, JSON.stringify({ updatedAt: new Date().toISOString(), sample: OFFICIAL, count: results.length, results }, null, 2));
  console.log(JSON.stringify({ ok: true, verified: results.length, total: out.length, sample: OFFICIAL }));
})();
