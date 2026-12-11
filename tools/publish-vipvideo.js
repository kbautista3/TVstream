'use strict';
/*
 * publish-vipvideo.js —— 把云端实测结果转成 VipVideo 客户端可直接消费的线路清单。
 *
 * 输入: data/verified.json（verify-parses.js 产出；缺失时回退 data/parse_apis.json）
 * 输出: data/vipvideo_list.json
 *
 * VipVideo 的线路格式是「前缀式」：parser + 原始播放页地址。
 * 所以这里把模板里的 {url} 去掉，并确保前缀以 = 结尾（renderer.js 的 composeParserUrl
 * 对以 = / ? / & 结尾的前缀直接做字符串拼接）。
 *
 * 用法: node tools/publish-vipvideo.js [--force]
 *   --force  即使本轮 verified 为 0 也写文件（默认不写，保留上一版）
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const VERIFIED = path.join(DATA_DIR, 'verified.json');
const PARSE_APIS = path.join(DATA_DIR, 'parse_apis.json');
const OUT = path.join(DATA_DIR, 'vipvideo_list.json');

const FULL_PLATFORMS = ['tencent', 'iqiyi', 'youku', 'mgtv', 'bilibili'];
const BANNED = /luckyblank/i;

function readJson(p, fallback) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')); }
  catch (e) { return fallback; }
}

// https://aibox.eu.org/?url={url} -> https://aibox.eu.org/?url=
// https://jx.lxyy.club/index.php?url={url} -> ...?url=
// 已经是前缀（无 {url}）则原样保留
function toPrefix(url) {
  let u = String(url || '').trim();
  u = u.replace(/\{url\}\s*$/i, '');
  u = u.replace(/\{URL\}\s*$/i, '');
  u = u.replace(/\s+$/, '');
  if (!/^https?:\/\//i.test(u)) return '';
  // 结尾必须能直接拼地址
  if (/[?&=]$/.test(u)) return u;
  // 兜底：补 ?url= 
  return u + (u.includes('?') ? '&url=' : '?url=');
}

function loadSource() {
  const v = readJson(VERIFIED, null);
  if (v && Array.isArray(v.results) && v.results.length) {
    return { items: v.results, updatedAt: v.updatedAt || null, from: 'verified.json' };
  }
  const p = readJson(PARSE_APIS, null);
  const apis = (p && p.parseApis) || [];
  const items = apis.filter(a => a && a.verified)
    .map(a => ({ name: a.name, type: a.type || 'iframe', url: a.url, verified: true, playsOn: a.playsOn || [] }));
  return { items, updatedAt: null, from: 'parse_apis.json' };
}

function buildList(items) {
  const seenUrl = new Set();
  const seenName = new Set();
  const rows = [];

  items.forEach((it, idx) => {
    const rawName = String(it.name || '').trim();
    if (BANNED.test(rawName) || BANNED.test(String(it.url || ''))) return;
    const url = toPrefix(it.url);
    if (!url) return;
    if (it.verified === false) return;
    const name = rawName || `线路${idx + 1}`;
    if (seenUrl.has(url)) return;
    if (seenName.has(name)) return;
    seenUrl.add(url);
    seenName.add(name);

    const playsOn = Array.isArray(it.playsOn) ? it.playsOn.filter(x => FULL_PLATFORMS.includes(x)) : [];
    const fullPlatform = FULL_PLATFORMS.every(p => playsOn.includes(p));
    rows.push({
      name,
      url,
      type: it.type || 'iframe',
      playsOn,
      fullPlatform,
      _order: idx
    });
  });

  rows.sort((a, b) => {
    if (a.fullPlatform !== b.fullPlatform) return a.fullPlatform ? -1 : 1;
    if (b.playsOn.length !== a.playsOn.length) return b.playsOn.length - a.playsOn.length;
    return a._order - b._order;
  });
  rows.forEach((r, i) => { r.priority = i + 1; delete r._order; });
  return rows;
}

(function main() {
  const force = process.argv.includes('--force');
  const src = loadSource();
  let list = buildList(src.items || []);

  const prev = readJson(OUT, null);
  const prevCount = (prev && prev.count) || 0;
  const prevList = (prev && Array.isArray(prev.list)) ? prev.list : [];

  // 非倒退发布：本轮实测数比上一版少时，把上一版里「本轮没重新验到」的线路并回来，
  // 避免一次网络不顺的跑批把好清单冲成两三条。实测到的新线路排在前面。
  if (list.length && list.length < prevCount) {
    const fresh = new Set(list.map(r => r.url));
    const carried = prevList
      .filter(p => p && typeof p.url === 'string' && /^https?:\/\//i.test(p.url))
      .filter(p => !fresh.has(p.url))
      .map(p => ({
        name: String(p.name || '线路').trim(),
        url: p.url,
        type: p.type || 'iframe',
        playsOn: Array.isArray(p.playsOn) ? p.playsOn : [],
        fullPlatform: !!p.fullPlatform,
        fromPrevious: true
      }));
    if (carried.length) {
      const merged = list.concat(carried);
      // 重新排序：全平台优先 -> 覆盖平台多优先 -> 本轮实测优先
      merged.sort((a, b) => {
        if (a.fullPlatform !== b.fullPlatform) return a.fullPlatform ? -1 : 1;
        if ((b.playsOn || []).length !== (a.playsOn || []).length) return (b.playsOn || []).length - (a.playsOn || []).length;
        if (!!a.fromPrevious !== !!b.fromPrevious) return a.fromPrevious ? 1 : -1;
        return 0;
      });
      merged.forEach((r, i) => { r.priority = i + 1; });
      console.log(`[carry] 本轮实测 ${list.length} 条 < 上一版 ${prevCount} 条，并入上一版未重验的 ${carried.length} 条`);
      list = merged;
    }
  }

  if (!list.length) {
    console.warn(`[skip] 本轮没有可用线路（来源 ${src.from}），保留上一版 ${prevCount} 条，不覆盖 ${path.basename(OUT)}`);
    if (!force) process.exit(0);
  }

  const fullCount = list.filter(r => r.fullPlatform).length;
  const payload = {
    schema: 1,
    updatedAt: new Date().toISOString(),
    sourceUpdatedAt: src.updatedAt,
    source: 'github-actions',
    generator: 'TVStreamWeb/tools/publish-vipvideo.js',
    count: list.length,
    fullCount,
    partialCount: list.length - fullCount,
    fullPlatformStandard: FULL_PLATFORMS,
    list
  };

  fs.writeFileSync(OUT, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify({ ok: true, out: path.relative(ROOT, OUT), count: list.length, full: fullCount, from: src.from }));
})();
