# anericn 定制分支说明

本仓库 fork 自 [LibreSpark/LibreTV](https://github.com/LibreSpark/LibreTV)。定制改动都在 **`anericn` 分支**上（也是仓库的默认分支），`main` 分支保留的是 2025 年的旧版内容，没有改动。部署在 https://tv.anericn.top 。

## 定制内容：全站共享源

上游的源配置只存在各自浏览器里。这个分支增加了「设置 → 源管理 → 全站共享」：管理员可以把本机当前启用的点播源和直播源同步到服务器，所有登录用户打开站点时都会自动获得这些源，并且默认勾选。

- **同步语义**：服务器上的列表会被整体替换成本机当前启用的那一份。取消勾选某个共享源再同步，就会把它从服务器移除。涉及移除时会先弹窗确认。
- **权限**：查看需要登录，修改还要额外输入管理密码 `ADMIN_PASSWORD`。只知道访问密码 `PASSWORD` 的人不能修改。
- **存储**：数据存在 `DATA_DIR/server-sources.json`，镜像里的默认路径是 `/app/data`，用数据卷 `libretv-data` 持久化。
- **下发**：`/api/status` 只在用户登录后才把共享源并入 `defaultSources` / `defaultLiveSources`，未登录的访客看不到。客户端复用上游的「部署者预置源」逻辑。共享源的 key 按地址哈希生成（`srv_…` / `srvlive_…`），增删其他条目不会让已有源的 key 变化。
- **去重**：同步成功后，本机与共享源地址相同的点播源会被取消勾选，但不删除，旧的观看历史仍能找到来源。本机手动添加的同地址直播源会被移除，共享直播源保持启用。另外搜索时会按地址去重，同一个源只搜一次。

### 改动的文件

新增文件（上游没有，合并时不会冲突）：

- `src/lib/server-sources.ts`、`src/lib/admin-auth.ts`、`src/lib/server-sources-sync.ts`，以及各自的 `*.test.ts`
- `src/app/api/admin/sources/route.ts`（及测试）
- `src/components/server-sources-panel.tsx`
- `.github/workflows/anericn-image.yml`、`.github/workflows/anericn-upstream-sync.yml`
- `ANERICN.md`（本文件）

对上游文件只做了少量修改，代码里都用 `anericn` 注释标出：

| 文件 | 改动 |
| --- | --- |
| `src/app/api/status/route.ts` | 登录后并入共享源 |
| `src/components/auth.tsx` | 登录成功后重新拉取 `/api/status`，不再复用登录前的缓存 |
| `src/components/source-manager.tsx` | 加一个「全站共享」标签；共享源的徽章显示为「全站共享」 |
| `src/lib/store.ts` | `allLiveSources` 按地址去重 |
| `src/app/page.tsx` | 搜索时按地址对已选源去重（本机源与共享源地址相同时只搜一次） |
| `Dockerfile` / `docker-compose.yml` / `.env.example` / `.gitignore` | 数据目录、数据卷、`ADMIN_PASSWORD` |

## 定制内容：画质标签显示码率，并按「档位 → 码率」排序

实测下来，采集站的片源大多只有一档清晰度，分辨率普遍不低。真正决定画面清不清楚的是码率：同一部片在不同源上，码率可能从 0.5 Mbps 到 7 Mbps 不等。所以这个分支在画质徽章上加了码率（如「1080P 4.1M」），并按以下规则排序：

- **换源面板**：当前源置顶；其余可用的源按档位、码率从高到低排；画质相同再比测速；不可用的排在最后。
- **搜索卡片展开的来源列表**：先比档位，同档位再比码率。

码率有三个来源：

1. **多档 master 列表**：取最高档的 `AVERAGE-BANDWIDTH`，没有这一项时取 `BANDWIDTH`。
2. **单档列表**：在最长的那段正片里（避开插播广告）取中间分片，用 `Range: bytes=0-0` 请求它，从响应头读出完整大小，再除以分片时长。分片本身不下载。BYTERANGE 列表直接放弃。
3. **播放时实测**：按 hls.js 实际下载的分片累计计算，攒够 20 秒后上报，之后每 60 秒更新一次。实测值会覆盖探测值。

### 改动的文件

新增文件：`src/lib/quality-bitrate.ts`、`src/lib/quality-bitrate-probe.ts`、`src/lib/bitrate-meter.ts`，以及各自的 `*.test.ts`。

对上游文件的修改：

| 文件 | 改动 |
| --- | --- |
| `src/lib/types.ts` | `QualityEntry` / `QualityProbeResult` 加 `kbps` |
| `src/lib/quality.ts` | `mergeQualityEntries` 保留码率；只带码率的实测不升格为实测条目 |
| `src/lib/quality-probe.ts` | 探测结果带上码率 |
| `src/lib/quality-probe.test.ts` | fMP4 用例允许只取头部的 Range 请求 |
| `src/app/api/quality/route.ts` | 缓存里加 `kbps` |
| `src/components/use-quality-probe.ts` | 探测结果 → 缓存条目时带上 `kbps` |
| `src/components/quality-badge.tsx` | 档位后面显示码率 |
| `src/components/switch-source.tsx` | 按档位 → 码率排序，画质相同再比测速 |
| `src/components/video-card.tsx` | 同档位按码率排序 |
| `src/components/player-shell.tsx` | 新增 `onBitrate`，按已下载分片实测码率 |
| `src/app/watch/page.tsx` | 把实测码率写回画质缓存 |

### 多档源也核实实际分片（不再直接采信 m3u8 声明值）

采集站的 master 列表里写的分辨率和码率，常常是模板值。比如非凡、量子每部片都声明 1080×608 @ 800K，实际分片却是 1920×1080 @ 约 1.5 Mbps；光速每部片都声明 4096 kbps，实际约 1.5 Mbps。所以现在探测的做法是：

- 多档源沿着最高档追到实际视频分片（最多再嵌套一层 master），用分片里的真实分辨率（取短边）和真实码率。
- 核实成功时，高度和码率都只用实测值，码率没测到也不拿声明值凑数。
- 核实失败时退回声明值，并标为 `unverified`：服务端缓存 2 分钟，浏览器缓存 6 小时，到期后重新核实。
- 上线时每个浏览器会执行一次 `quality-cache-reset.ts`，清掉旧的「探测」画质记录（播放实测的记录保留）。

相关改动：`quality-probe.ts`（新增 `verifyTopVariant`，分片解析统一取短边）、`quality.ts`（`unverified` 的 6 小时有效期）、`api/quality/route.ts`、`use-quality-probe.ts`、`types.ts`、`components/providers.tsx`（调用一次缓存重置），新增 `quality-cache-reset.ts`。

> 上游正在频繁迭代画质相关代码，以后合并上游时，冲突最可能出在上表这几个文件里。

## 定制内容：播放器拖动与触控手势

ArtPlayer 自带的进度条拖动和画面手势，按 UA 判断是不是手机。用桌面版 UA 的平板只会走鼠标事件，手指拖进度条完全没反应。进度条也没有设置 `touch-action`，全屏时横向拖动容易被浏览器拿去当系统手势。这个分支改用 Pointer Events 接管：

- **进度条**：在 `.art-progress` 里盖一层命中区 `.art-progress-hit`。它设置了 `touch-action: none` 和指针捕获，往上还多留了 8px，手指不用精确按在细线上。鼠标、手指、触控笔都能拖。拖动时只预览位置和时间，松手才跳转，避免 HLS 反复拉分片。
- **画面（只响应手指）**：横滑快进或快退，满宽对应 2 分钟，短片按总时长封顶，松手生效。长按 3 倍速，松手恢复。纵向滑动照常滚动页面。控制栏、设置面板和按钮上的触摸不触发这些手势。ArtPlayer 自带的 `gesture` 已关闭。
- **叠加层进播放器**：跳过片头片尾按钮、提示、撤销按钮现在挂在 `$player` 里面。原生全屏时只显示 `$player`，以前这些元素在全屏下看不到。
- **桌面控制栏**：鼠标停在控制栏上或正在拖动时，控制栏不自动收起。以前全屏时鼠标在进度条上停一下再按，进度条已经滑走了。

新增文件：`src/components/player-touch.ts`、`src/lib/player-gestures.ts`（及测试）。对上游文件的修改：`src/components/player-shell.tsx`（接入手势、`gesture: false`、叠加层改用 portal、控制栏收起条件）、`src/app/globals.css`（命中区样式）。

## 定制内容：继续观看与观看历史备份

观看历史本来就存在本机 IndexedDB 里（上游功能）。这个分支补了三处：

- **首页「继续观看」**：首页显示最近 12 条观看记录，海报上带集数和进度条，点一下回到上次看到的集数和位置。点「全部记录」会打开观看历史抽屉。
- **备份和导入**：观看历史抽屉底部可以导出和导入 JSON 文件，文件里包含历史和每集进度。导入时按更新时间合并，本机更新的记录不会被旧备份覆盖，合并后仍只保留 100 条。导入的文件按不可信输入逐条校验，坏条目会跳过，海报和源地址只接受 http(s)。
- **手机顶栏**：观看历史图标直接放在顶栏，不用再打开菜单。触屏上历史条目的删除按钮常显。

新增文件：`src/components/continue-watching.tsx`、`src/components/use-history-link.ts`、`src/lib/history-backup.ts`（及测试）。对上游文件的修改：`src/app/page.tsx`、`src/components/header.tsx`、`src/components/history-panel.tsx`、`src/lib/db.ts`（新增 `readHistoryForBackup`、`importHistoryBackup`）。

## 镜像

推送到 `anericn` 分支后，GitHub Actions（`anericn-image`）会先跑类型检查和单测，通过后构建 `linux/amd64` 镜像：

- `ghcr.io/fatal0607/libretv:anericn`（滚动标签，始终指向最新一次构建）
- `ghcr.io/fatal0607/libretv:<版本>-anericn`，例如 `2.19.5-anericn`
- `ghcr.io/fatal0607/libretv:sha-<短提交号>`（回滚时用）

## 跟进上游更新

### 自动同步

工作流 `anericn-upstream-sync` 每天北京时间 10:30 运行一次，也可以在 Actions 页面手动触发，或者执行 `gh workflow run anericn-upstream-sync.yml --ref anericn -R Fatal0607/LibreTV`。修改这个工作流文件并推送到 `anericn` 时，它也会运行一次。它会拉取上游 `LibreSpark/LibreTV` 的 `main` 分支，尝试合并进 `anericn`，合并提交信息为 `chore: merge upstream vX.Y.Z`：

- **已经是最新**：什么也不做。
- **无冲突，且 `npm ci`、`npm run typecheck`、`npm test` 都通过**：直接推送到 `anericn`，然后显式触发 `anericn-image` 构建镜像。用 `GITHUB_TOKEN` 推送的提交不会触发 push 事件，所以需要显式触发。
- **有冲突或检查失败**：不推送 `anericn`，而是把合并结果提交到 `upstream-sync/<日期>-<上游短提交号>` 分支，再开一个 PR 到 `anericn`。PR 描述里会列出冲突文件，冲突标记原样留在分支上。同一个上游提交只开一个 PR。处理方法：在这个分支上解决冲突后，用 **merge commit** 方式合并 PR，不要用 squash。合并后推送到 `anericn` 会自动构建镜像。
- **上游改动了 `.github/workflows/` 下的文件**：`GITHUB_TOKEN` 没有推送工作流文件的权限，这时运行会直接失败并报出文件名，需要按下面的步骤手动合并。

**定时触发的前提**：GitHub 只认**默认分支**上的工作流文件里的 `schedule`，所以本 fork 的默认分支已经设为 `anericn`（Settings → General）。这只是仓库设置，`main` 的内容没有改动。

### 手动合并

```bash
git fetch upstream
git switch anericn
git merge upstream/main -m "chore: merge upstream vX.Y.Z"   # 有冲突时，基本只会出现在上表的几个文件里
npm ci && npm run typecheck && npm test
git push origin anericn        # 推送后会自动构建新镜像
```

合并上游时不要推送 `v*` 标签：上游自带的 `docker-publish.yml` 只在推送这类标签时触发。

## 服务器部署

服务器上的部署目录是 `/opt/libretv`。`.env` 里需要配置以下变量：

- `PASSWORD`：访问密码
- `ADMIN_PASSWORD`：管理密码
- `PROXY_SECRET`：内部签名密钥
- `LIBRETV_IMAGE`：要部署的镜像

更新版本的步骤：

```bash
cd /opt/libretv && docker compose pull && docker compose up -d
```

## 定制内容：给移动端 App 下发弹幕服务地址

移动端 App（追剧鸭）的弹幕来自自建的弹幕服务，地址里带访问口令。口令不能写进 App 的安装包和热更新包（任何人都能下载到），所以由本站在登录后下发：

- 环境变量 `DANMAKU_API_URL`，形如 `https://danmu.example.com/<TOKEN>`。不设就是不提供弹幕。
- `GET /api/danmaku/config`：必须登录，返回 `{ "baseUrl": "…" | null }`，响应禁止缓存。App 拿到后直接连弹幕服务（弹幕服务按来源限流，不经本站转发，每台手机各算各的）。
- 网页端不使用这个接口。

新增文件（上游没有，合并时不会冲突）：`src/lib/danmaku-config.ts`、`src/app/api/danmaku/config/route.ts`（及测试）。对上游文件的修改：`docker-compose.yml`、`.env.example` 各加了一个环境变量。
