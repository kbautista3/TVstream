'use strict';
// 采集后的验证：候选(candidates.json) + 现有清单 -> 预筛 -> 真实浏览器在【多平台真实样本】上实测
// 样本来自 data/test_urls.json（腾讯/爱奇艺/优酷/芒果/B站 各一条真实播放链接）
// 用法: node tools/verify-parses.js
// 环境: CHROME_PATH；MAX_CANDIDATES 进入浏览器测试的候选数(default 30)
const fs = require('fs');
const path = require('path');
let chromium;
try { chromium = require('playwright').chromium; } catch (e) { chromium = require('playwright-core').chromium; }

const ROOT = path.join(__dirname, '..');
const DATA = path.join(ROOT, 'data', 'parse_apis.json');
const CAND = path.join(ROOT, 'data', 'candidates.json');
const VERIFIED = path.join(ROOT, 'data', 'verified.json');
const TESTURLS = path.join(ROOT, 'data', 'test_urls.json');
const MAX_TEST = Number(process.env.MAX_CANDIDATES || 80);
const MAX_CONC = Number(process.env.MAX_CONCURRENCY || 4);
const MIN_VERIFIED = Number(process.env.MIN_VERIFIED || 9);
const KNOWN_GOOD = ['jx.lxyy.club', 'aibox.eu.org', '45.207.198.92', 'jx.77flv.cc', 'pouyun.com', '77dpw.vip', 'bd.jx.cn', 'aidouer.net', 'free.maccms.xyz'];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';

let SAMPLES = [{ platform: 'tencent', url: 'https://v.qq.com/x/cover/mzc002001bk7moh/d4103tgs92z.html' }];
try { const t = JSON.parse(fs.readFileSync(TESTURLS, 'utf8')); if (t.urls && t.urls.length) SAMPLES = t.urls; } catch (e) { }

function build(tpl, raw) { const e = encodeURIComponent(raw); if (tpl.includes('{url}')) return tpl.replace('{url}', e); if (tpl.endsWith('=')) return tpl + e; if (tpl.includes('url=')) return tpl + e; return tpl + '?url=' + e; }
const PARKED = /(for sale|has expired|domain may be|buy this domain|this domain|域名.*(出售|转让|过期)|网站.*(出售|转让)|配资|官网首页)/i;
const GAMB = /(澳门|博彩|娱乐场|注册送|棋牌|彩票|尊龙|太阳城|威尼斯|真人视讯|捕鱼|投注|电子游艺|首存|返水|六合彩)/;

async function prefilter(url) {
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 8000);
  try {
    const r = await fetch(build(url, SAMPLES[0].url), { headers: { 'User-Agent': UA }, redirect: 'follow', signal: ctrl.signal });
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
  try { await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 12000 }).catch(() => { }); await page.waitForTimeout(Number(process.env.BROWSER_WAIT_MS || 4000)); r = await page.evaluate(EVAL).catch(() => r); } catch (e) { }
  if (!r.playing && depth > 0) { for (const fu of (r.iframes || [])) { if (!/url=|jiexi|\/jx|play|api/i.test(fu)) continue; const inner = await testOne(ctx, fu, depth - 1); if (inner.playing) { await page.close().catch(() => { }); return { ...inner, viaIframe: fu }; } } }
  await page.close().catch(() => { });
  return r;
}

(async () => {
  const base = (JSON.parse(fs.readFileSync(DATA, 'utf8')).parseApis) || [];
  let cands = [];
  try { cands = (JSON.parse(fs.readFileSync(CAND, 'utf8')).candidates) || []; } catch (e) { }
  const map = new Map();
  base.forEach(a => { if (/^https?:/.test(a.url || '')) map.set(a.url, { name: a.name || 'base', url: a.url }); });
  cands.forEach(c => { if (/^https?:/.test(c.url || '') && !map.has(c.url)) map.set(c.url, { name: c.name || 'cand', url: c.url }); });
  const all = [...map.values()];
  console.log('样本平台:', SAMPLES.map(s => s.platform).join(','), '| 候选总数:', all.length, '| 预筛中...');

  const survivors = []; let i = 0; const PC = 24;
  await Promise.all(Array.from({ length: PC }, async () => { while (i < all.length) { const it = all[i++]; if (await prefilter(it.url)) survivors.push(it); } }));
  base.filter(a => a.verified).forEach(a => { if (!survivors.find(s => s.url === a.url)) survivors.unshift({ name: a.name, url: a.url }); });
  const testList = survivors.slice(0, MAX_TEST);
  console.log('预筛通过:', survivors.length, '| 进入浏览器测试:', testList.length, '(每源跑', SAMPLES.length, '个样本)');

  const launchOpts = { headless: true, args: ['--no-sandbox', '--disable-gpu', '--mute-audio'] };
  if (process.env.CHROME_PATH) launchOpts.executablePath = process.env.CHROME_PATH;
  else if (process.platform === 'win32') { const p = 'C:/Users/Harley/AppData/Local/ms-playwright/chromium-1255/chrome-win64/chrome.exe'; if (fs.existsSync(p)) launchOpts.executablePath = p; }
  const browser = await chromium.launch(launchOpts);
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 640 } });

  const info = new Map(); // url -> {playing, playsOn[]}
  let idx = 0; const CONC = MAX_CONC;
  async function worker() {
    while (idx < testList.length) {
      const it = testList[idx++];
      const playsOn = [];
      for (let si = 0; si < SAMPLES.length; si++) {
        // 首平台失败就不可能是全平台，直接淘汰，节省大量 90 分钟预算
        if (si > 0 && playsOn.length === 0) break;
        const s = SAMPLES[si];
        const r = await testOne(ctx, build(it.url, s.url), 1);
        if (r.playing) playsOn.push(s.platform);
      }
      const v = playsOn.length > 0;
      info.set(it.url, { playing: v, playsOn });
      console.log((v ? 'OK   ' : 'no   ') + String(it.name).slice(0, 16).padEnd(16) + '[' + playsOn.join(',') + ']');
    }
  }
  await Promise.all(Array.from({ length: CONC }, worker));
  await browser.close();

  const out = base.map(a => ({ ...a }));
  const byUrl = new Map(out.map(a => [a.url, a]));
  for (const it of testList) {
    const inf = info.get(it.url) || { playing: false, playsOn: [] };
    if (byUrl.has(it.url)) { byUrl.get(it.url).verified = inf.playing; byUrl.get(it.url).playsOn = inf.playsOn; byUrl.get(it.url).lastCheck = Date.now(); }
    else if (inf.playing) out.push({ id: 'auto_' + Math.random().toString(36).slice(2, 8), name: it.name, type: 'iframe', url: it.url, enabled: true, verified: true, playsOn: inf.playsOn, platforms: [], lastCheck: Date.now() });
  }
  // 只保留 verified 接口，不再把未验证/失效接口写回清单
  const FULL_PLATFORMS = ['tencent', 'iqiyi', 'mgtv']; // 最低全平台标准：腾讯/爱奇艺/芒果
  const allVerified = out.filter(a => a.verified && !/luckyblank/i.test(String(a.name || '') + ' ' + String(a.url || ''))).map(a => ({ ...a, enabled: true }));
  const isFull = a => FULL_PLATFORMS.every(p => (a.playsOn || []).includes(p));
  const full = allVerified.filter(isFull).slice(0, 10);
  const partial = allVerified.filter(a => !isFull(a) && (a.playsOn || []).length > 0).slice(0, 10);
  const selected = [...full, ...partial];
  selected.forEach((a, k) => { a.priority = k + 1; });
  if (selected.length < MIN_VERIFIED) {
    console.error(`[FAIL] only ${selected.length} verified, required ${MIN_VERIFIED}; keep existing GitHub data`);
    process.exit(2);
  }
  fs.writeFileSync(DATA, JSON.stringify({ parseApis: selected }, null, 2));
  const results = selected.map(a => ({ name: a.name, type: a.type, url: a.url, verified: true, playsOn: a.playsOn || [], fullPlatform: isFull(a) }));
  fs.writeFileSync(VERIFIED, JSON.stringify({ updatedAt: new Date().toISOString(), samples: SAMPLES, count: results.length, fullCount: full.length, partialCount: partial.length, fullPlatformTarget: 10, fullPlatformStandard: FULL_PLATFORMS, partialTarget: 10, results }, null, 2));
  console.log(JSON.stringify({ ok: true, verified: results.length, full: full.length, partial: partial.length, total: selected.length, platforms: SAMPLES.map(s => s.platform) }));
})();
