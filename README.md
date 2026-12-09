# TVStreamWeb —— VIP 视频解析聚合（网页版）

一个真正能用的网页版：**搜片名 → 聚合多个采集站出海报 → 选集 → 直接播放**；官方 VIP 播放页走 **iframe 解析通道**（多源可切换）；并带**每日自动抓取+测试+更新解析接口**与 m3u8 广告过滤。

> 参考了 [88lin/video_vip](https://github.com/88lin/video_vip)：它的核心是「资源库(苹果CMS采集接口)搜索直连 + 多解析接口」，本站把这套搬到了浏览器网页 + 本地 Node 后端。

## 启动

```bash
cd TVStreamWeb
npm install          # 已装好可跳过（express + cheerio）
node server.js       # 默认 http://127.0.0.1:8790
# 换端口： PORT=9000 node server.js
```

打开 **http://127.0.0.1:8790**。后端用系统 `curl` 抓取（本机 Node 直连部分 IP 会被挡，curl 走系统代理常能通），失败回退 `fetch`。

## 三条播放通道（重点）

1. **采集站直连（推荐，最稳）**：搜索片名 → 聚合多个「苹果CMS(MacCMS)采集站」→ 出海报/剧集 → 选集直接拿 `.m3u8` 直链播放（内置 hls.js + 代理，支持 AES-128 加密流、拖动）。
   - 采集站接口形如 `https://xxx/api.php/provide/vod/`，`ac=detail&wd=关键词` 返回 JSON，`vod_play_url` 里就是 `第01集$https://.../index.m3u8`。
   - 默认已内置并实测可用：**光速、金鹰、红牛、魔都、360**（另附非凡/量子/暴风/天空/飞速/卧龙/无尽可选，默认停用）。
2. **iframe 解析通道**：官方 VIP 播放页（腾讯/爱奇艺/优酷/芒果/B站）→ 后端返回多个解析源 → 前端用 `<iframe>` 内嵌解析页，解析站自己渲染播放器。可一键切换解析源/新窗口打开。
   - 默认解析源：789解析、lxyy解析、bd解析、202617解析、无损云（均来自公开网络，来自 88lin/video_vip 等项目收集）。
3. **直链测试**：粘贴任意 `m3u8` / `mp4` 直接播，验证播放器与代理。

## 目录

```
TVStreamWeb/
├─ server.js          # 后端：搜索/详情/解析/自动抓取测试/定时/流代理/广告过滤
├─ data/
│  ├─ sources.json        # 采集站源（type=maccms, api=.../provide/vod/）
│  ├─ parse_apis.json     # 解析接口（type=json 服务端直链 / type=iframe 内嵌）
│  ├─ api_sources.json    # 自动更新的抓取源 + 各平台测试样本
│  ├─ schedule.json       # 每日定时 + 上次/下次
│  ├─ last_update.json    # 上次更新结果
│  └─ update.log          # 更新日志
├─ public/{index.html,app.js,style.css,hls.min.js}
└─ package.json
```

## 怎么用

- **看片**：搜索框搜「庆余年」→ 点海报 → 选线路（`xxxm3u8` 为直连）→ 点集数 → 播放。
- **官方 VIP 页**：选平台或自动识别 → 搜片名 → 点结果 → 在 iframe 里看，必要时点「▶ 下一个源」切换。
- **管理源**：设置 → 解析接口（启停/排序/重测）、自动更新/定时、数据源(JSON)。

## 每日自动更新解析接口

- `data/schedule.json` 定时：到点自动从 GitHub 配置（TVBox/CatVod 的 `parses`）抓取 → 逐个测试 → 只保留可用按延迟排序写回 `parse_apis.json`。
- 错过补跑：休眠/重启错过时点，启动即补跑一次后重排次日。
- 每分钟兜底轮询；运行锁防并发；**0 可用保留旧清单**。
- 结果写 `last_update.json`/`update.log`，页面显示上次/下次。

> 说明：自动更新维护的是 JSON/服务端可解析的接口；iframe 解析源是网页内嵌播放，无法在服务端「测出可播」，按需在页面里手动切换。

## 后端接口

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/config` | 全部配置（含 schedule/platforms）|
| POST | `/api/config` | 保存 sources / parseApis / apiSources |
| GET | `/api/health` | 健康检查 |
| POST | `/api/search` | `{keyword}` 聚合搜索（MacCMS + HTML 源）|
| POST | `/api/detail` | `{item}` 详情：返回多线路 + 剧集 |
| GET | `/api/resolve?url=&platform=&api=` | 播放页→直链，或返回 iframe 解析候选 |
| POST | `/api/update-parse-apis` | 手动抓取+测试+保存 |
| GET/POST | `/api/schedule` | 读/设置每日定时 |
| POST | `/api/schedule/run-now` | 立即跑一次 |
| POST | `/api/test-apis` | 重测现有接口 |
| POST | `/api/check-parse-apis` | 快速判活：HTTP 200/停放/赌博/死链（轻量）|
| POST | `/api/deep-check` | 深度实测：真实无头 Chromium 逐个打开解析源，判是否真出画面 |
| POST | `/api/official-search` | 官网搜索：无头浏览器从 B站/芒果 等官网抓官方结果（点开即可解析播放）|
| GET/POST | `/api/gh-sync` | 读/存 GitHub 结果同步地址 |
| POST | `/api/sync-from-github` | 从 GitHub 拉 `verified.json`，同步各源"实测可播"标记 |
| GET | `/api/proxy?url=&referer=&adFilter=1` | 流代理（m3u8 重写、AES key 代理、Range、广告过滤）|

## 解析源健康检测（让"能用的排前面"）

- 设置→解析接口→「检测全部解析源（判活）」：逐个探测解析页，判定**ok / dead(死链) / parked(域名停放) / gambling(赌博广告)**，可用的自动排到最前，死链/垃圾自动沉底。
- `/api/resolve` 只把**健康(ok)** 的 iframe 源推给前端；全被判死时才回退到全部，避免直接给你一堆垃圾页。
- 播放器里点 **「▶ 下一个源」** 一键轮换；底部每个源可单独点。当前显示 `解析源：xxx（1/14）`。
- 首次启动若没有健康数据会自动后台检测一次；也可随时手动检测。

## 真实浏览器实测（解决"测过但仍不能用"）

- 之前"测试通过"只代表**网页能打开**（HTTP 200），不代表能播——这是很多解析源"看着 ok、点了没画面"的原因。
- 现在有两级检测：
  - **快速判活**：HTTP 200 + 排除停放/赌博/死链（秒级，粗筛）。
  - **深度实测**：用无头 Chromium（playwright 驱动本机 chrome）真正打开每个解析源，等播放器加载后检查是否有 `<video>` 真的在播（`readyState≥2` 且有画面），**只有真出画面的标 ✅ 并排最前**。
- 入口：设置→解析接口→「深度实测（真实浏览器·判能否出画面）」。后端 `POST /api/deep-check`，脚本 `tools/verify-parses.js`（依赖已装 `playwright-core` + 本机 Chromium）。
- 也可命令行跑：`node tools/verify-parses.js`（默认用腾讯样本，可传自定义样本 URL）。
- 实测结论（腾讯样本，324 候选→46 存活→真能播）：**仅 `lxyy` 与 `aibox.eu.org` 两个** 真出画面（约 86 分钟 4K）。这就是把"假通过"换成"真验证"的价值。

## 官网搜索（搜官方链接 → 直接解析播放）

- 搜索源固定为**官网**（腾讯/优酷/爱奇艺/B站/芒果）；资源库搜索接口仍保留在 `/api/search`，但前端不再作为入口。
- 选「官网」后搜索，后端用无头 Chromium 打开各平台官方搜索页，抓**官方播放页链接**返回；**点结果直接跳进解析播放器**（默认 lxyy 解析该官方页并播放）。
- 实测可用：**B站、芒果TV、腾讯视频、优酷、爱奇艺（5 个全通）**。
  - 腾讯：`pbaccess.video.qq.com/.../MbSearch`（POST JSON）→ `v.qq.com/x/cover/{cid}/{vid}.html`。
  - 优酷：`search.youku.com/api/search`（GET JSON）→ `v.youku.com/v_show/id_*.html`。
  - 爱奇艺：`mesh.if.iqiyi.com/portal/lw/search/homePageV3`（GET JSON）→ 只取 iqiyi 自家 `www.iqiyi.com/v_*.html`。
  - B站/芒果：无头浏览器抓官方搜索页。
  - **按平台自动优选解析源**：优酷/爱奇艺 → `aibox`；腾讯/B站/芒果 → `lxyy`（均已实测可出片）。
  - 若某条链接仍不出画面，点「▶ 下一个源」轮换（`45.207.198.92` 等也可用）。
- **点结果的动作**：直接用该平台优选解析源播放（腾讯/B站/芒果→lxyy，优酷/爱奇艺→aibox），无需手动粘贴。
- **结果只保留正片**：按"有剧集数 / 标题以片名开头 / 主类型"判定，并过滤花絮、预告、片段、解说、新闻、合集、精讲等；同名去重。
- 顶部「官网搜索（新窗口）」按钮可在官网自行浏览，找到的 VIP 页也可直接搜索片名回来点结果。

## GitHub Actions 每天自动采集 + 验证（本地只同步结果）

`.github/workflows/verify-parses.yml` 每天 04:00(北京) 在云端跑两步：
1. **采集** `tools/collect-parses.js`：从多个公开来源（TVBox 配置 `m.json/js.json/0821.json`、Army121 接口清单、whyyy-404 油猴脚本、ttt 清单等）抓解析接口，去重归一化为 `{url}` 模板，产出 `data/candidates.json`（实测可采到约 320 条）。
2. **验证** `tools/verify-parses.js`：先 HTTP 预筛（200 / 非停放 / 非赌博），再用真实无头 Chromium 逐个打开看是否真出画面；`lxyy / aibox / 45.207.198.92` 为已知可用白名单强制保留。结果写回 `data/parse_apis.json`、`data/verified.json` 并自动提交。
3. **本地使用**：设置→解析接口底部「从 GitHub 同步解析源」，**直接填仓库地址**（如 `https://github.com/你的名/仓库`）→「保存地址」→「立即同步」。同步会拉取仓库里的 `data/parse_apis.json`（完整源清单：新增/更新名称、类型、启停、平台）和 `data/verified.json`（实测可播标记），并按可播排序。**配置后启动时与每 12 小时自动拉取**，本机不用跑浏览器。也支持 `verified.json` 直链（jsdelivr / raw.githubusercontent）。
4. 首次：把 `TVStreamWeb/` 推到 GitHub 仓库（**需 public**，jsdelivr/raw 免 token）→ Actions 手动 Run 一次生成结果 → 回工具填仓库地址即可。
5. 也可在 Actions 页面手动触发（workflow_dispatch）。

## 已实测（本机）

- **官方链接解析（lxyy）**：默认解析源 `lxyy解析(推荐)` 实测可出片——腾讯官方页 → 4K、时长约 86 分钟正常播放；B站 → 正常播放。粘官方播放页默认就走 lxyy。
- **搜索**：搜「庆余年」聚合 5 个采集站 → 30 条带海报结果；搜「三体」42 条；单次搜索约 4~5s（含失效源超时截断）。
- **真实播放**：庆余年第二季 第01集 → `readyState=4`、`currentTime` 推进、时长 2730s、无 error（AES-128 加密 HLS 经代理正常解密播放）。
- **详情多线路**：光速源给出 `gsm3u8(直连)` + `gsyun(页面)` 两条线路，直连线路 36 集 m3u8。
- **iframe 通道**：官方腾讯页 → 返回 5 个解析源，内嵌 `789解析` 页面并渲染播放器 UI，可切换/新窗口打开。
- **代理**：主/子 m3u8 全量重写、`EXT-X-KEY` 也走代理、mp4 Range 返回 206。

## 说明与边界

- 采集站与解析接口都来自公开网络，可用性/清晰度由提供方决定，会变化；这就是要「每日自动更新 + 多源切换」的原因。
- 采集站视频里可能内嵌片头广告（视频本身内容，非网页广告，无法从流里剔除）；m3u8 的**独立广告分片**会被「广告过滤」清掉。
- 官方大平台正片是 DRM/签名，服务端抓不到裸 m3u8；本站对该类走 iframe 解析源（解析站自己解密/播放）。
- 数据都在 `data/`，改完无需重启（每个请求现读）。

## 关于「官方 VIP 链接解析」的真实情况（重要）

- 官方大平台（腾讯/爱奇艺/优酷/芒果）正片是 **DRM（Widevine 等）+ 签名 URL + 反爬**，服务端抓不到裸 m3u8；「免费解析官方 VIP」只能依赖**第三方解析网站**在浏览器里替你解密/播放。
- 2026 年这类公开解析站**大量失效**。本机实测：把你这条腾讯链接丢给 13 个 TVBox 配置里的 JSON 解析接口，几乎全部**连不上或 403**；789 解析甚至返回了 `403` 的假 mp4 源。这不是本站 bug，是这些免费接口本身挂了。
- 本站对官方链接的做法：`/api/resolve` 会依次 ①从播放页尝试直接抽 m3u8 → ②服务端 JSON 解析 → ③给出一批 **iframe 解析源**，让浏览器内嵌解析页去播。解析源在「解析接口」里可启用/排序/新增。
- **想让它真的能解析**：在「设置 → 解析接口 → 手动编辑 JSON」里，把你自己找到的、**当前有效**的解析接口加进去，`type` 用 `iframe`（网页型）或 `json`（返回 json 直链型），`url` 里用 `{url}` 占位，例如：
  ```json
  { "id": "my1", "name": "我的解析", "type": "iframe", "url": "https://有效解析站/?url={url}", "enabled": true, "priority": 1 }
  ```
  保存后，搜片名点结果，就会用你加的接口解析。
- **稳定能看的替代**：顶部搜索「资源库」（5 个采集站），是同一部剧的高清源，直接 m3u8 播放——这也是这类项目（88lin、whyyy-404 等）真正依赖的片源。

## 官方站点直达

搜索后会出现「官网搜索（新窗口）」一行：腾讯/爱奇艺/优酷/芒果/B站，可点开在官网自行浏览。


## 每日解析接口采集

- `tools/collect-parses.js`：从公开接口清单、TVBox 配置源采集，当前可抓取约 469 条候选（含 80 个配置文件展开）
- `tools/verify-parses.js`：先做 HTTP 预筛，再用真实 Chromium 在腾讯/爱奇艺/优酷/芒果/B站五个样本上实测；默认最多验证 150 条
- `.github/workflows/verify-parses.yml`：每天北京时间 04:00 自动运行并提交 `data/parse_apis.json`、`data/verified.json`、`data/candidates.json`
- 新增实测可用：`77flv`（五平台播放通过）
