'use strict';
// 采集后的验证：候选(candidates.json) + 现有清单 -> 预筛 -> 真实浏览器在【多平台多样本】上实测
//
// 样本来自 data/test_urls.json：腾讯/爱奇艺/优酷/芒果/B站，每平台 1~2 条真实播放页。
// 逐平台尝试（同平台的样本按顺序试，任一命中即算该平台可用），
// 不再「首个平台失败就整条淘汰」——那会让只在优酷/B站可用的线路永远验不出来。
//
// 用法: node tools/verify-parses.js
// 环境:
//   CHROME_PATH            指定 chromium
//   MAX_CANDIDATES         进入浏览器测试的候选数(default 60)
//   MAX_CONCURRENCY        并发标签页(default 6)
//   SAMPLES_PER_PLATFORM   每平台最多试几个样本(default 2)
//   BROWSER_WAIT_MS        打开解析页后的等待(default 4500)
//   MIN_VERIFIED           低于此数则保持上一版数据(default 3)
const fs = require('fs');
const path = require('path');
let chromium;
try { chromium = require('playwright').chromium; } catch (e) { chromium = require('playwright-core').chromium; }

const ROOT = path.join(__dirname, '..');
const DATA = path.join(ROOT, 'data', 'parse_apis.json');
const CAND = path.join(ROOT, 'data', 'candidates.json');
const VERIFIED = path.join(ROOT, 'data', 'verified.json');
const TESTURLS = path.join(ROOT, 'data', 'test_urls.json');
const MAX_TEST = Number(process.env.MAX_CANDIDATES || 60);
const MAX_CONC = Number(process.env.MAX_CONCURRENCY || 6);
const MIN_VERIFIED = Number(process.env.MIN_VERIFIED || 3);
const PER_PLATFORM = Number(process.env.SAMPLES_PER_PLATFORM || 2);
const WAIT_MS = Number(process.env.BROWSER_WAIT_MS || 4500);
const CLICK_WAIT_MS = Number(process.env.CLICK_WAIT_MS || 2500);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';

// 全平台标准（与 publish-vipvideo.js 保持一致）
const FULL_PLATFORMS = ['tencent', 'iqiyi', 'youku', 'mgtv', 'bilibili'];

// ---- 样本：按平台分组 ----
let SAMPLES = [{ platform: 'tencent', url: 'https://v.qq.com/x/cover/mzc002001bk7moh/d4103tgs92z.html' }];
try {
  const t = JSON.parse(fs.readFileSync(TESTURLS, 'utf8'));
  if (t.urls && t.urls.length) SAMPLES = t.urls.filter(x => x && x.platform && /^https?:/i.test(x.url || ''));
} catch (e) { }

const BY_PLATFORM = new Map();
for (const s of SAMPLES) {
  if (!FULL_PLATFORMS.includes(s.platform)) continue;
  if (!BY_PLATFORM.has(s.platform)) BY_PLATFORM.set(s.platform, []);
  BY_PLATFORM.get(s.platform).push(s.url);
}
// 按固定顺序验证：先大平台，后 B 站
const PLATFORM_ORDER = FULL_PLATFORMS.filter(p => BY_PLATFORM.has(p));

function build(tpl, raw) {
  const e = encodeURIComponent(raw);
  if (tpl.includes('{url}')) return tpl.replace('{url}', e);
  if (tpl.endsWith('=')) return tpl + e;
  if (tpl.includes('url=')) return tpl + e;
  return tpl + '?url=' + e;
}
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
  return {
    playing: videos.some(x => x.rs >= 2 && !x.err && (x.dur > 1 || x.ct > 0.2)),
    videos,
    iframes: [...document.querySelectorAll('iframe')].map(f => f.src).filter(s => /^https?:/i.test(s)).slice(0, 3)
  };
};

async function testOne(ctx, target, depth) {
  const page = await ctx.newPage();
  let r = { playing: false, videos: [], iframes: [] };
  try {
    await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 12000 }).catch(() => { });
    await page.waitForTimeout(WAIT_MS);
    r = await page.evaluate(EVAL).catch(() => r);
    // 很多解析页在无用户手势时只加载元数据（readyState 0/1），点一下才真正起播。
    // 优酷样本就是这样：不点永远判失败，会把只在优酷可用的线路误杀。
    if (!r.playing) {
      const vp = await page.viewportSize().catch(() => null);
      await page.mouse.click(Math.round((vp && vp.width ? vp.width : 1000) / 2), Math.round((vp && vp.height ? vp.height : 640) / 2)).catch(() => { });
      await page.waitForTimeout(CLICK_WAIT_MS);
      r = await page.evaluate(EVAL).catch(() => r);
    }
  } catch (e) { }
  if (!r.playing && depth > 0) {
    for (const fu of (r.iframes || [])) {
      if (!/url=|jiexi|\/jx|play|api/i.test(fu)) continue;
      const inner = await testOne(ctx, fu, depth - 1);
      if (inner.playing) { await page.close().catch(() => { }); return { ...inner, viaIframe: fu }; }
    }
  }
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

  const sampleCount = PLATFORM_ORDER.reduce((n, p) => n + Math.min(PER_PLATFORM, BY_PLATFORM.get(p).length), 0);
  console.log('平台:', PLATFORM_ORDER.join(','), '| 样本条数:', SAMPLES.length, '| 每条候选最多试:', sampleCount, '次');
  console.log('候选总数:', all.length, '| 预筛中...');

  const survivors = []; let i = 0; const PC = 24;
  await Promise.all(Array.from({ length: PC }, async () => { while (i < all.length) { const it = all[i++]; if (await prefilter(it.url)) survivors.push(it); } }));
  base.filter(a => a.verified).forEach(a => { if (!survivors.find(s => s.url === a.url)) survivors.unshift({ name: a.name, url: a.url }); });
  const testList = survivors.slice(0, MAX_TEST);
  console.log('预筛通过:', survivors.length, '| 进入浏览器测试:', testList.length);

  const launchOpts = { headless: true, args: ['--no-sandbox', '--disable-gpu', '--mute-audio'] };
  if (process.env.CHROME_PATH) launchOpts.executablePath = process.env.CHROME_PATH;
  else if (process.platform === 'win32') {
    const p = 'C:/Users/Harley/AppData/Local/ms-playwright/chromium-1255/chrome-win64/chrome.exe';
    if (fs.existsSync(p)) launchOpts.executablePath = p;
  }
  const browser = await chromium.launch(launchOpts);
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 640 } });

  const info = new Map(); // url -> { playing, playsOn[] }
  let idx = 0;
  async function worker() {
    while (idx < testList.length) {
      const it = testList[idx++];
      const playsOn = [];
      // 逐平台：同一平台内按样本顺序试，任一命中即认为该平台可用
      for (const platform of PLATFORM_ORDER) {
        const urls = BY_PLATFORM.get(platform).slice(0, PER_PLATFORM);
        let hit = false;
        for (const sampleUrl of urls) {
          const r = await testOne(ctx, build(it.url, sampleUrl), 1);
          if (r.playing) { hit = true; break; }
        }
        if (hit) playsOn.push(platform);
      }
      info.set(it.url, { playing: playsOn.length > 0, playsOn });
      console.log((playsOn.length ? 'OK   ' : 'no   ') + String(it.name).slice(0, 16).padEnd(16) + '[' + playsOn.join(',') + ']');
    }
  }
  await Promise.all(Array.from({ length: MAX_CONC }, worker));
  await browser.close();

  const out = base.map(a => ({ ...a }));
  const byUrl = new Map(out.map(a => [a.url, a]));
  for (const it of testList) {
    const inf = info.get(it.url) || { playing: false, playsOn: [] };
    if (byUrl.has(it.url)) {
      const row = byUrl.get(it.url);
      row.verified = inf.playing;
      row.playsOn = inf.playsOn;
      row.lastCheck = Date.now();
    } else if (inf.playing) {
      out.push({ id: 'auto_' + Math.random().toString(36).slice(2, 8), name: it.name, type: 'iframe', url: it.url, enabled: true, verified: true, playsOn: inf.playsOn, platforms: [], lastCheck: Date.now() });
    }
  }

  const allVerified = out
    .filter(a => a.verified && !/luckyblank/i.test(String(a.name || '') + ' ' + String(a.url || '')))
    .map(a => ({ ...a, enabled: true }));

  const isFull = a => FULL_PLATFORMS.every(p => (a.playsOn || []).includes(p));
  const isWide = a => (a.playsOn || []).length >= 3;

  const full = allVerified.filter(isFull).slice(0, 10);
  const wide = allVerified.filter(a => !isFull(a) && isWide(a)).slice(0, 10);
  const partial = allVerified.filter(a => !isFull(a) && !isWide(a) && (a.playsOn || []).length > 0).slice(0, 8);
  const selected = [...full, ...wide, ...partial];
  selected.forEach((a, k) => { a.priority = k + 1; });

  // 每个平台有几条线路可用（诊断用，直接看出样本是否铺开）
  const coverage = {};
  for (const p of FULL_PLATFORMS) coverage[p] = allVerified.filter(a => (a.playsOn || []).includes(p)).length;

  const STATUS = path.join(ROOT, 'data', 'verify_status.json');
  const statusBase = {
    at: new Date().toISOString(),
    candidates: all.length,
    prefilterPassed: survivors.length,
    tested: testList.length,
    verifiedAll: allVerified.length,
    full: full.length,
    wide: wide.length,
    partial: partial.length,
    selected: selected.length,
    minRequired: MIN_VERIFIED,
    samples: SAMPLES,
    samplesPerPlatform: PER_PLATFORM,
    coverage
  };

  if (selected.length < MIN_VERIFIED) {
    // 阈值不达标属于「本轮数据没变好」，不是流水线崩溃：
    // 保留旧的 verified.json / parse_apis.json 不动，只记录状态并正常退出。
    fs.writeFileSync(STATUS, JSON.stringify({ ok: false, reason: `only ${selected.length} verified, required ${MIN_VERIFIED}`, ...statusBase }, null, 2));
    console.warn(`[KEEP] only ${selected.length} verified (< ${MIN_VERIFIED}); existing data kept, nothing written`);
    process.exit(0);
  }

  fs.writeFileSync(DATA, JSON.stringify({ parseApis: selected }, null, 2));
  const results = selected.map(a => ({
    name: a.name,
    type: a.type,
    url: a.url,
    verified: true,
    playsOn: a.playsOn || [],
    fullPlatform: isFull(a),
    platforms: (a.playsOn || []).length
  }));
  fs.writeFileSync(VERIFIED, JSON.stringify({
    updatedAt: new Date().toISOString(),
    samples: SAMPLES,
    coverage,
    count: results.length,
    fullCount: full.length,
    wideCount: wide.length,
    partialCount: partial.length,
    fullPlatformStandard: FULL_PLATFORMS,
    results
  }, null, 2));
  fs.writeFileSync(STATUS, JSON.stringify({ ok: true, ...statusBase }, null, 2));
  console.log(JSON.stringify({ ok: true, verified: results.length, full: full.length, wide: wide.length, partial: partial.length, coverage }));
})();
