'use strict';
// 搜索回归测试：node tools/test-search.js [BASE_URL]
// 断言每个"片名→平台"至少返回 N 条正片结果；失败会以非 0 退出。
const BASE = process.argv[2] || 'http://127.0.0.1:8790';
const CASES = [
  { kw: '庆余年', platform: 'tencent', min: 3 },
  { kw: '三体', platform: 'tencent', min: 1 },
  { kw: '繁花', platform: 'tencent', min: 1 },
  { kw: '奔跑吧', platform: 'tencent', min: 5 },
  { kw: '极限挑战', platform: 'tencent', min: 5 },
  { kw: '现在就出发', platform: 'tencent', min: 5 },
  { kw: '欢迎来龙餐馆', platform: 'tencent', min: 1 },
  { kw: '欢迎来龙餐馆', platform: 'youku', min: 1 },
  { kw: '欢迎来龙餐馆', platform: 'mgtv', min: 1 },
  { kw: '欢迎来龙餐馆', platform: 'iqiyi', min: 1 },
  { kw: '龙餐厅', platform: 'tencent', min: 1 },
  { kw: '龙餐厅', platform: 'iqiyi', min: 1 },
  { kw: '狂飙', platform: 'iqiyi', min: 1 },
  { kw: '甄嬛传', platform: 'youku', min: 1 },
  { kw: '密室大逃脱8', platform: 'mgtv', min: 3 }
];
async function search(kw, platform) {
  const r = await fetch(BASE + '/api/official-search', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ keyword: kw, platform })
  });
  return r.json();
}
(async () => {
  let pass = 0, fail = 0;
  for (const c of CASES) {
    let items = [];
    try { const j = await search(c.kw, c.platform); items = j.items || []; } catch (e) { }
    const ok = items.length >= c.min;
    if (ok) pass++; else fail++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${c.platform.padEnd(8)} ${c.kw.padEnd(8)} 结果=${String(items.length).padStart(3)} 期望>=${c.min}` + (ok ? '' : '  ✗'));
    if (!ok && items.length) items.slice(0, 3).forEach(x => console.log('        - ' + (x.title || '').slice(0, 30)));
  }
  console.log(`\n合计 ${CASES.length}，通过 ${pass}，失败 ${fail}`);
  process.exit(fail ? 1 : 0);
})();
