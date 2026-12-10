'use strict';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const PLATFORM_NAMES = { iqiyi: '爱奇艺', tencent: '腾讯视频', youku: '优酷', mgtv: '芒果TV', bilibili: 'B站' };
const OFFICIAL_SEARCH = {
  tencent: 'https://v.qq.com/x/search/?q=',
  iqiyi: 'https://so.iqiyi.com/so/q_',
  youku: 'https://so.youku.com/search_video/q_',
  mgtv: 'https://so.mgtv.com/so?k=',
  bilibili: 'https://search.bilibili.com/all?keyword='
};
function renderOfficial(kw) {
  const bar = $('#officialBar'); if (!bar) return;
  if (!kw) { bar.classList.add('hidden'); bar.innerHTML = ''; return; }
  const enc = encodeURIComponent(kw);
  bar.classList.remove('hidden');
  bar.innerHTML = '<span class="offlabel">🔎 官网搜索（新窗口打开）：</span>';
  Object.keys(OFFICIAL_SEARCH).forEach(k => {
    const a = document.createElement('a');
    a.className = 'pbtn'; a.target = '_blank'; a.rel = 'noreferrer';
    a.href = OFFICIAL_SEARCH[k] + enc; a.textContent = PLATFORM_NAMES[k];
    bar.appendChild(a);
  });
}

let state = { config: null, platform: 'auto', apis: [], lastDirect: '', searchMode: 'official' };
let hls = null;
let currentTitle = '';
let currentReferer = '';
let lastResolveUrl = '';

function showStatus(t) { $('#status').textContent = t || ''; }
async function getJSON(url) { const r = await fetch(url); return r.json(); }
async function postJSON(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  return r.json();
}
function escapeHtml(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function fmtTime(ts) { return ts ? new Date(ts).toLocaleString() : '—'; }

function detectPlatform(url) {
  try {
    const h = new URL(url).hostname.toLowerCase();
    if (/iqiyi\.com|iq\.com/.test(h)) return 'iqiyi';
    if (/v\.qq\.com|qq\.com/.test(h)) return 'tencent';
    if (/youku\.com|tudou\.com/.test(h)) return 'youku';
    if (/mgtv\.com/.test(h)) return 'mgtv';
    if (/bilibili\.com|b23\.tv/.test(h)) return 'bilibili';
  } catch (e) { }
  return null;
}

// ---------------- 配置加载 ----------------
async function loadConfig() {
  state.config = await getJSON('/api/config');
  const cfg = state.config;
  state.apis = cfg.parseApis || [];

  // 样本
  const samples = (cfg.apiSources && cfg.apiSources.samples) || {};
  ['tencent', 'iqiyi', 'youku', 'mgtv', 'bilibili'].forEach(p => {
    const el = $('#sample_' + p); if (el) el.value = samples[p] || '';
  });
  $('#apiSourcesText').value = ((cfg.apiSources && cfg.apiSources.sources) || []).join('\n');
  $('#sourcesText').value = JSON.stringify(cfg.sources || [], null, 2);
  $('#apisText').value = JSON.stringify(cfg.parseApis || [], null, 2);

  // 定时
  const s = cfg.schedule || {};
  $('#schedEnabled').checked = !!s.enabled;
  $('#schedHour').value = s.hour != null ? s.hour : 3;
  $('#schedMin').value = s.minute != null ? s.minute : 0;
  $('#schedStatus').textContent = `上次运行：${fmtTime(s.lastRunTs)}　下次运行：${fmtTime(s.nextRunTs)}　${s.lastResult || ''}`;

  const lu = cfg.lastUpdate || {};
  $('#updateStatus').textContent = lu.ts ? `上次更新：${fmtTime(lu.ts)}　${lu.info || ''}` : '尚未更新过，点「立即运行一次」或等定时任务。';

  try { const g = await getJSON('/api/gh-sync'); if ($('#ghSyncUrl')) $('#ghSyncUrl').value = g.url || ''; } catch (e) { }

  renderApiTable();
}

// ---------------- 解析接口表格 ----------------
function platformLabel(api) {
  const core = ['tencent', 'iqiyi', 'mgtv'];
  const pf = Array.isArray(api.playsOn) && api.playsOn.length ? api.playsOn : (Array.isArray(api.platforms) ? api.platforms : []);
  if (core.every(x => pf.includes(x))) return '全平台';
  if (!pf.length) return '通用';
  return pf.map(x => PLATFORM_NAMES[x] || x).join(' / ');
}
function renderApiTable() {
  const box = $('#apiTable');
  box.innerHTML = '';
  const apis = state.apis;
  $('#apiSummary').textContent = `共 ${apis.length} 个，启用 ${apis.filter(a => a.enabled !== false).length} 个。`;
  if (!apis.length) { box.innerHTML = '<div class="hint">暂无解析接口，去「自动更新 / 定时」抓取测试。</div>'; return; }
  apis.forEach((api, idx) => {
    const row = document.createElement('div');
    row.className = 'api-row';
    const badH = ['dead', 'parked', 'gambling'].includes(api.health);
    const hMap = { ok: '✔', dead: '✗', parked: '停', gambling: '赌' };
    const hTxt = hMap[api.health] || '·';
    const hTitle = '健康：' + (api.health || '未检测') + (api.lastCheck ? '（' + new Date(api.lastCheck).toLocaleString() + '）' : '');
    row.innerHTML = `
      <span class="pri">${idx + 1}</span>
      <span class="nm" title="${escapeHtml(api.url)}">${escapeHtml(api.name || 'remote')}${api.verified ? ' ✅' : ''}</span>
      <span class="tp">${escapeHtml(api.type || 'json')}</span>
      <span class="pf">${escapeHtml(platformLabel(api))}</span>
      <span class="lat">${api.latencyMs != null ? api.latencyMs + 'ms' : '—'}</span>
      <span class="ok ${badH ? 'bad' : 'good'}" title="${hTitle}">${hTxt}</span>
      <label class="sw"><input type="checkbox" ${api.enabled !== false ? 'checked' : ''} /> 启用</label>
      <span class="ops">
        <button class="mini up" ${idx === 0 ? 'disabled' : ''}>↑</button>
        <button class="mini down" ${idx === apis.length - 1 ? 'disabled' : ''}>↓</button>
        <button class="mini test">测试</button>
      </span>`;
    row.querySelector('input[type=checkbox]').onchange = (e) => { api.enabled = e.target.checked; persistApis(); };
    const up = row.querySelector('.up'); if (up) up.onclick = () => { if (idx > 0) { swap(idx, idx - 1); } };
    const down = row.querySelector('.down'); if (down) down.onclick = () => { if (idx < apis.length - 1) swap(idx, idx + 1); };
    row.querySelector('.test').onclick = () => testOne(api, row);
    box.appendChild(row);
  });
}
function swap(i, j) {
  const a = state.apis;
  [a[i], a[j]] = [a[j], a[i]];
  a.forEach((x, k) => x.priority = k + 1);
  persistApis().then(renderApiTable);
}
async function persistApis() {
  state.apis.forEach((x, k) => x.priority = k + 1);
  await postJSON('/api/config', { parseApis: state.apis });
}
async function testOne(api, row) {
  const cell = row.querySelector('.lat'); const okc = row.querySelector('.ok');
  cell.textContent = '测试中…';
  try {
    const r = await postJSON('/api/test-apis', {});
    state.apis = r.parseApis || state.apis;
    renderApiTable();
  } catch (e) { cell.textContent = '失败'; }
}

// ---------------- 平台选择 ----------------
function bindPlatforms() {
  $$('#platbar .plat').forEach(btn => {
    btn.onclick = () => {
      $$('#platbar .plat').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.platform = btn.dataset.plat;
      const badge = $('#platBadge');
      if (badge) badge.textContent = btn.dataset.plat === 'auto' ? '' : ('平台：' + (PLATFORM_NAMES[btn.dataset.plat] || btn.dataset.plat));
    };
  });
}

// ---------------- 搜索 ----------------
async function doSearch() {
  const kw = $('#kw').value.trim();
  if (!kw) return;
  renderOfficial(kw);
  $('#episodes').innerHTML = '';
  $('#results').innerHTML = '';
  showStatus('正在从官网搜索…（腾讯 / 优酷 / 爱奇艺 / B站 / 芒果）');
  try {
    const r = await postJSON('/api/official-search', { keyword: kw, platform: state.platform });
    renderResults(r.items || []);
    showStatus(r.items && r.items.length ? `官网结果 ${r.items.length} 条 —— 点开直接解析播放` : '该平台官网搜索无正片结果：换个关键词，或切到「自动识别」试试');
  } catch (e) { showStatus('官网搜索失败：' + e.message); }
}
function renderResults(items) {
  const box = $('#results'); box.innerHTML = '';
  items.forEach((it) => {
    const div = document.createElement('div');
    div.className = 'card';
    const off = !!it.official;
    div.innerHTML = `<img class="cover" src="${escapeHtml(it.cover || '')}" onerror="this.style.opacity=0" />
      <div class="meta"><div class="title">${escapeHtml(it.title)}</div>
      <div class="sub">${off ? '<b style="color:#ffd54f">官网</b> · ' : ''}${escapeHtml(it.sourceName || it.platformName || '')}${it.remarks ? (' · ' + escapeHtml(it.remarks)) : ''}${it.external ? ' · 点击打开官网' : ''}</div></div>`;
    div.onclick = off
      ? () => {
        if (it.external) { window.open(it.url, '_blank'); return; }
        if (it.episodes && it.episodes.length > 1) { openOfficialEpisodes(it); }
        else { currentTitle = it.title; showStatus('正在解析官方链接…'); resolveAndPlay(it.url); }
      }
      : () => openDetail(it);
    box.appendChild(div);
  });
}
async function openDetail(item) {
  currentTitle = item.title;
  showStatus('加载剧集…');
  $('#episodes').innerHTML = '';
  try {
    const r = await postJSON('/api/detail', { item });
    const lines = r.lines || [];
    const eps = r.episodes || (lines[0] && lines[0].episodes) || [];
    const box = $('#episodes'); box.innerHTML = '';
    const head = document.createElement('div'); head.className = 'eps-head';
    head.textContent = `${item.title}${item.remarks ? '（' + item.remarks + '）' : ''}`;
    box.appendChild(head);
    const wrap = document.createElement('div'); wrap.className = 'eps';
    const renderEps = (list) => {
      wrap.innerHTML = '';
      list.forEach((ep) => {
        const b = document.createElement('div'); b.className = 'ep'; b.textContent = ep.name;
        b.title = ep.direct ? '直连 m3u8' : '需解析';
        b.onclick = () => { currentTitle = `${item.title} ${ep.name}`; resolveAndPlay(ep.playUrl); };
        wrap.appendChild(b);
      });
    };
    if (lines.length > 1) {
      const lr = document.createElement('div'); lr.className = 'lines';
      lines.forEach((ln, i) => {
        const lb = document.createElement('button');
        lb.className = 'pbtn' + (i === 0 ? ' active' : '');
        lb.textContent = ln.from + (ln.direct ? '（直连）' : '');
        lb.onclick = () => { [...lr.querySelectorAll('button')].forEach((b, j) => b.classList.toggle('active', j === i)); renderEps(ln.episodes); showStatus(`线路 ${ln.from}：${ln.episodes.length} 集`); };
        lr.appendChild(lb);
      });
      box.appendChild(lr);
    }
    renderEps(eps);
    box.appendChild(wrap);
    showStatus(eps.length ? '' : '没采集到剧集，换一个数据源或关键词试试。');
  } catch (e) { showStatus('详情失败：' + e.message); }
}

// 官方结果：列出全部集数供选（腾讯合集带 episodeInfoList）
async function openOfficialEpisodes(item) {
  currentTitle = item.title;
  let eps = item.episodes || [];
  if (item.platform === 'tencent') {
    const cid = item.cid || ((String(item.url || '').match(/\/x\/cover\/([^\/]+)/) || [])[1] || '');
    const vid = String(((eps[0] && eps[0].url) || item.url || '')).split('/').pop().replace('.html', '');
    if (cid) {
      showStatus('加载完整选集…');
      try {
        const r = await getJSON('/api/album-episodes?platform=tencent&cid=' + encodeURIComponent(cid) + '&vid=' + encodeURIComponent(vid));
        if (r.episodes && r.episodes.length > eps.length) eps = r.episodes;
      } catch (e) { }
    }
  }
  item.episodes = eps;
  showStatus(`《${item.title}》共 ${eps.length} 集 —— 选一集播放`);
  const box = $('#episodes'); box.innerHTML = '';
  const head = document.createElement('div'); head.className = 'eps-head';
  head.textContent = `${item.title}（${eps.length} 集）`;
  const wrap = document.createElement('div'); wrap.className = 'eps';
  eps.forEach((ep, idx) => {
    const b = document.createElement('div'); b.className = 'ep';
    b.textContent = ep.name || ('第' + (idx + 1) + '集');
    b.title = ep.url || '';
    b.onclick = () => { currentTitle = item.title + ' ' + b.textContent; showStatus('正在解析…'); resolveAndPlay(ep.url); };
    wrap.appendChild(b);
  });
  box.appendChild(head); box.appendChild(wrap);
}

// ---------------- 解析 + 播放 ----------------
async function resolveAndPlay(playUrl) {
  if (!playUrl) return;
  lastResolveUrl = playUrl;
  const isMedia = /\.(m3u8|mp4)(\?|$)/i.test(playUrl);
  currentReferer = (!isMedia && /^https?:/i.test(playUrl)) ? playUrl : '';
  let plat = state.platform;
  if (plat === 'auto' || !plat) plat = detectPlatform(playUrl);
  showStatus('解析中…');
  try {
    let q = '/api/resolve?url=' + encodeURIComponent(playUrl);
    if (plat) q += '&platform=' + encodeURIComponent(plat);
    const r = await getJSON(q);
    if (r.direct) { showStatus(''); play(r.direct, r.api, r.platformName); }
    else if (r.iframes && r.iframes.length) { showStatus('走 iframe 解析通道…'); playIframe(r.iframes, r.platformName); }
    else showStatus('解析失败：没有可用解析接口。到「设置 → 自动更新 / 定时」点「立即运行一次」，或直接粘贴 m3u8 地址测试。');
  } catch (e) { showStatus('解析异常：' + e.message); }
}
function hideIframe() {
  const f = $('#piframe'); if (f) { f.classList.add('hidden'); f.removeAttribute('src'); }
  const bar = $('#parseSrcBar'); if (bar) { bar.classList.add('hidden'); bar.innerHTML = ''; }
  const v = $('#video'); if (v) v.classList.remove('hidden');
}
function clearPlayer() {
  const video = $('#video');
  if (hls) { try { hls.destroy(); } catch (e) { } hls = null; }
  video.pause(); video.removeAttribute('src'); video.load();
  hideIframe();
}
function play(url, apiName, platformName) {
  clearPlayer();
  state.lastDirect = url;
  const video = $('#video'); video.classList.remove('hidden');
  $('#playerTitle').textContent = currentTitle || '播放';
  const adEl = $('#adFilter'); const ad = adEl ? adEl.checked : true;
  $('#playerApi').textContent = (apiName ? '直链解析：' + apiName + '　' : '') + (platformName ? '平台：' + platformName + '　' : '') + (currentReferer ? 'Referer 已带' : '') + (ad ? '　广告过滤：开' : '');
  openModal('#playerModal');
  const proxyUrl = '/api/proxy?url=' + encodeURIComponent(url)
    + (currentReferer ? ('&referer=' + encodeURIComponent(currentReferer)) : '')
    + (ad ? '&adFilter=1' : '');
  if (/\.m3u8(\?|$)/i.test(url)) {
    if (window.Hls && window.Hls.isSupported()) {
      hls = new window.Hls({ maxBufferLength: 30 });
      hls.loadSource(proxyUrl); hls.attachMedia(video);
      hls.on(window.Hls.Events.ERROR, (e, d) => { if (d && d.fatal) showStatus('播放错误：' + d.type + '/' + d.details); });
    } else { video.src = proxyUrl; }
  } else { video.src = proxyUrl; }
  video.play().catch(() => { });
}
// iframe 解析通道：直接内嵌解析页播放（适合官方 VIP 页、解析站为 webview 型）
function playIframe(list, platformName) {
  clearPlayer();
  const video = $('#video'); video.classList.add('hidden');
  const f = $('#piframe'); const bar = $('#parseSrcBar');
  $('#playerTitle').textContent = currentTitle || '播放';
  bar.classList.remove('hidden'); bar.innerHTML = '';
  f.classList.remove('hidden');
  if (!list || !list.length) { showStatus('没有可用的 iframe 解析接口'); return; }
  openModal('#playerModal');
  let cur = 0;
  const op = document.createElement('a');
  op.className = 'pbtn'; op.textContent = '新窗口打开'; op.target = '_blank'; op.rel = 'noreferrer';
  const show = (idx) => {
    cur = (idx + list.length) % list.length;
    f.src = list[cur].url;
    [...bar.querySelectorAll('button.pbtn[data-i]')].forEach((b) => b.classList.toggle('active', +b.dataset.i === cur));
    $('#playerApi').textContent = `解析源：${list[cur].name}（${cur + 1}/${list.length}）` + (platformName ? ('　平台：' + platformName) : '') + '　— 此处没画面就点「▶ 下一个源」';
    op.href = list[cur].url;
  };
  const nx = document.createElement('button');
  nx.className = 'pbtn next'; nx.textContent = '▶ 下一个源';
  nx.onclick = () => show(cur + 1);
  bar.appendChild(nx);
  list.forEach((it, idx) => {
    const b = document.createElement('button');
    b.className = 'pbtn' + (idx === 0 ? ' active' : '');
    b.dataset.i = idx;
    b.textContent = it.name + (it.verified ? ' ✅' : '');
    b.onclick = () => show(idx);
    bar.appendChild(b);
  });
  bar.appendChild(op);
  show(0);
}

// ---------------- 模态框 / 保存 ----------------
function openModal(sel) { $(sel).classList.add('show'); }
function closeModal(sel) { $(sel).classList.remove('show'); if (sel === '#playerModal') clearPlayer(); }

async function saveUpdater() {
  const samples = {};
  ['tencent', 'iqiyi', 'youku', 'mgtv', 'bilibili'].forEach(p => { const v = ($('#sample_' + p) || {}).value; if (v && v.trim()) samples[p] = v.trim(); });
  const apiSources = {
    sources: $('#apiSourcesText').value.split('\n').map(s => s.trim()).filter(Boolean),
    samples,
    sampleVideoUrl: samples.tencent || (state.config && state.config.apiSources && state.config.apiSources.sampleVideoUrl) || ''
  };
  await postJSON('/api/config', { apiSources });
  $('#updateStatus').textContent = '已保存样本与抓取源。';
}
async function saveSchedule() {
  const body = { enabled: $('#schedEnabled').checked, hour: +$('#schedHour').value, minute: +$('#schedMin').value };
  const r = await postJSON('/api/schedule', body);
  if (r.ok) $('#schedStatus').textContent = `已保存　下次运行：${fmtTime(r.schedule.nextRunTs)}`;
}
async function runNow() {
  $('#schedStatus').textContent = '抓取并测试中…（可能需 10~90 秒）';
  $('#btnRunNow').disabled = true;
  try {
    const r = await postJSON('/api/schedule/run-now', {});
    const res = r.result || {};
    $('#schedStatus').textContent = r.ok ? `完成：抓取 ${res.fetched} 源 · 候选 ${res.candidates} · 可用 ${res.saved}。下次运行：${fmtTime(r.schedule.nextRunTs)}` : ('失败：' + (r.error || ''));
    await loadConfig();
  } catch (e) { $('#schedStatus').textContent = '更新失败：' + e.message; }
  $('#btnRunNow').disabled = false;
}
async function saveSources() {
  try { const arr = JSON.parse($('#sourcesText').value); await postJSON('/api/config', { sources: arr }); showStatus('数据源已保存'); }
  catch (e) { showStatus('JSON 格式错误：' + e.message); }
}
async function saveApisJson() {
  try { const arr = JSON.parse($('#apisText').value); state.apis = arr; await persistApis(); showStatus('解析接口已保存'); renderApiTable(); }
  catch (e) { showStatus('JSON 格式错误：' + e.message); }
}
async function addApi() {
  const name = ($('#newApiName').value || '').trim();
  let url = ($('#newApiUrl').value || '').trim();
  const type = $('#newApiType').value;
  if (!url) { showStatus('请填写解析接口 URL'); return; }
  if (!url.includes('{url}')) {
    if (url.endsWith('=') || url.endsWith('&')) url += '{url}';
    else if (url.includes('url=')) url += '{url}';
    else url += (url.includes('?') ? '&' : '?') + 'url={url}';
  }
  const api = { id: 'custom_' + Date.now(), name: name || ('自定义解析' + (state.apis.length + 1)), type, url, enabled: true, priority: state.apis.length + 1, platforms: [] };
  state.apis.push(api);
  await persistApis();
  $('#newApiName').value = ''; $('#newApiUrl').value = '';
  renderApiTable();
  showStatus('已添加解析接口：' + api.name + '（粘官方链接试试）');
}

// ---------------- 绑定 ----------------
window.addEventListener('DOMContentLoaded', () => {
  loadConfig();
  bindPlatforms();

  $('#btnGhSave').onclick = async () => { await postJSON('/api/gh-sync', { url: $('#ghSyncUrl').value.trim() }); $('#ghSyncStatus').textContent = '已保存同步地址。'; };
  $('#btnGhSync').onclick = async () => {
    $('#ghSyncStatus').textContent = '同步中…';
    try {
      const r = await postJSON('/api/sync-from-github', { url: $('#ghSyncUrl').value.trim() });
      if (r.ok) { $('#ghSyncStatus').textContent = `同步完成：更新 ${r.updated}，新增 ${r.added}，实测可播 ${r.verified}/${r.total}`; await loadConfig(); }
      else $('#ghSyncStatus').textContent = '同步失败：' + (r.error || '');
    } catch (e) { $('#ghSyncStatus').textContent = '同步失败：' + e.message; }
  };

  $('#btnSearch').onclick = doSearch;
  $('#kw').addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch(); });
  

  $('#btnSettings').onclick = () => { loadConfig(); openModal('#settingsModal'); };
  $('#closeSettings').onclick = () => closeModal('#settingsModal');
  $('#closePlayer').onclick = () => closeModal('#playerModal');
  $('#btnRetry').onclick = () => { if (lastResolveUrl) resolveAndPlay(lastResolveUrl); };
  $('#btnCopyDirect').onclick = () => { if (state.lastDirect) { navigator.clipboard.writeText(state.lastDirect).then(() => showStatus('直链已复制')); } };

  $('#btnSaveUpdater').onclick = saveUpdater;
  $('#btnRunNow').onclick = runNow;
  $('#btnSaveSched').onclick = saveSchedule;
  $('#btnDeepCheck').onclick = async () => {
    showStatus('深度实测中：逐个用真实浏览器打开解析源，约 1~3 分钟，请稍候…');
    const b = $('#btnDeepCheck'); b.disabled = true;
    try {
      const r = await postJSON('/api/deep-check', {});
      state.apis = r.parseApis || state.apis;
      renderApiTable();
      showStatus(`深度实测完成：真能出画面 ${r.verified || 0} / ${state.apis.length}，可播的已排最前（名字后 ✅）`);
    } catch (e) { showStatus('深度实测失败：' + e.message); }
    b.disabled = false;
  };
  $('#btnCheckParses').onclick = async () => {
    showStatus('正在检测全部解析源（约 1~2 分钟，逐个判活）…');
    $('#btnCheckParses').disabled = true;
    try {
      const r = await postJSON('/api/check-parse-apis', {});
      state.apis = r.parseApis || state.apis;
      renderApiTable();
      showStatus(`检测完成：可用 ${r.okCount || 0} / ${state.apis.length}（可用的已排前面）`);
    } catch (e) { showStatus('检测失败：' + e.message); }
    $('#btnCheckParses').disabled = false;
  };
  $('#btnSaveApisJson').onclick = () => { $('#apisText').classList.toggle('hidden'); $('#btnSaveApis').classList.toggle('hidden'); };
  $('#btnSaveApis').onclick = saveApisJson;
  $('#btnAddApi').onclick = addApi;
  $('#btnSaveSources').onclick = saveSources;

  $$('.tab').forEach(t => t.onclick = () => {
    $$('.tab').forEach(x => x.classList.remove('active'));
    t.classList.add('active');
    $$('.tabpane').forEach(p => p.classList.toggle('hidden', p.dataset.pane !== t.dataset.tab));
  });
  $$('.modal').forEach(m => m.addEventListener('click', (e) => { if (e.target === m) closeModal('#' + m.id); }));
});
