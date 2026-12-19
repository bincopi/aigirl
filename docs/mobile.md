# 在手机上打开

这里有两种做法，**先看这一节，再决定往下读哪部分**：

1. **手机连电脑**（下面第一到三节）：电脑上跑服务端，手机用浏览器或 Capacitor 壳打开页面。
   改动最少，但手机必须能连到电脑。
2. **完全离线 App**（见文末"离线 App（路线 B）"）：服务端逻辑打进 APK，在手机里运行，
   数据库存在手机的 OPFS 里。出门也能用，但打包步骤多。

---

## 手机连电脑

服务端和前端是同一台机器上的两部分。手机上要能用，关键在于**页面和 `/api` 必须同源**：
前端的请求都是相对路径（`/api/v1/...`、`/live2d/...`），换一个域名就会出现 CORS 和资源 404。

下面三种方式按"能用范围"从窄到宽排列，可以同时准备。

## 一、局域网（最快，只在家）

```bash
npm run build          # 生成 apps/web/dist
HOST=0.0.0.0 ACCESS_TOKEN='换成至少8个字符的口令' npm run dev:server
```

服务端会自动托管 `apps/web/dist`，于是 `http://<笔记本 IP>:8787/` 就是一个完整可用的页面。
手机连同一个 wifi，浏览器打开这个地址，再到设置 → 模型 → 服务器填写同一访问口令。

- 优点：零配置，`http://` 下 iOS 也不会拦截麦克风/音频（本项目目前只用播放）。
- 缺点：出门就废；`http://` 不是安全上下文，以后要接麦克风必须换 HTTPS。

查本机 IP：

```bash
ip -4 addr show scope global | grep -oP 'inet \K[\d.]+'
```

非本机监听时服务端会强制要求 `ACCESS_TOKEN`。但口令走明文 HTTP 时只能防住
随手访问，**不要把 `HOST=0.0.0.0` 直接暴露到公网**；公网走第二种方式。

## 二、Cloudflare Tunnel（推荐，任何网络）

Cloudflare 免费，Tunnel 不需要开放路由器端口，也不用固定公网 IP。你有自己的域名时这是最省事的。

1. 域名接入 Cloudflare（NS 改成 Cloudflare 分配的两个）。
2. 安装 `cloudflared`：

   ```bash
   # Debian，走 Cloudflare 官方源，安装包约 20 MB
   sudo mkdir -p --mode=0755 /usr/share/keyrings
   curl -fsSL https://pkg.cloudflare.com/cloudflare-public-v2.gpg \
     | sudo tee /usr/share/keyrings/cloudflare-public-v2.gpg >/dev/null
   echo 'deb [signed-by=/usr/share/keyrings/cloudflare-public-v2.gpg] \
   https://pkg.cloudflare.com/cloudflared any main' \
     | sudo tee /etc/apt/sources.list.d/cloudflared.list
   sudo apt-get update -o Acquire::ForceIPv4=true
   sudo apt-get install -y cloudflared -o Acquire::ForceIPv4=true
   ```

3. 登录并建隧道（这一步会打开浏览器，需要你在本机点授权）：

   ```bash
   cloudflared tunnel login
   cloudflared tunnel create aigirl
   cloudflared tunnel route dns aigirl chat.你的域名
   ```

4. `~/.cloudflared/config.yml`：

   ```yaml
   tunnel: aigirl
   credentials-file: /home/cyb/.cloudflared/<隧道 ID>.json
   ingress:
     - hostname: chat.你的域名
       service: http://127.0.0.1:8787
     - service: http_status:404
   ```

5. 前台跑起来验证：

   ```bash
   cloudflared tunnel run aigirl
   ```

   手机上打开 `https://chat.你的域名/` 应该和本机一样。

### 一定要加 Cloudflare Access

隧道一开就是公网可达。即使另外设置了 `ACCESS_TOKEN`，也建议用 Access
免费挡在隧道前面：

1. Cloudflare 控制台 → Zero Trust → Access → Applications → Add an application → Self-hosted。
2. 域名填 `chat.你的域名`。
3. Policy：Action `Allow`，Include `Emails`，填你自己的邮箱。
4. 保存后手机第一次打开会要求邮箱验证码，之后有 Cookie 就不用了。

Access 只放行通过认证的人，`/api/v1/*` 也在保护范围内。**不做这一步不要长期开着隧道。**

### 让它开机自启

```bash
sudo cloudflared service install
sudo systemctl enable --now cloudflared
```

服务端本身没有随开机启动，需要的话用 systemd 或 tmux 管住 `npm run dev:server`。

## 三、开发时用 Vite 的热更新

`npm run dev` 会同时起 Vite（5173）和 Hono（8787），Vite 把 `/api` 代理到 8787。
`vite.config.ts` 已经设了 `host: true` 和 `allowedHosts: true`，所以：

```bash
npm run dev
# 手机访问 http://<笔记本 IP>:5173/
```

热更新能用，但 Vite 的 `/live2d` 走的是 `apps/web/public`，和构建后由 Hono 托管的那份是同一个目录，
所以两边的模型资源一致。

## iOS 上必须注意的两件事

1. **音频要先用一次用户手势解锁。** 页面在点"发送"或"试听"时会播一段 10 ms 静音来解锁
   `<audio>`；不做的话，回复到达时的自动朗读会被 Safari 静默拦下。
2. **`<audio>` 不要用 MediaSource。** Safari 不支持把 mp3 流塞进 MSE，所以服务端按句返回完整
   mp3，前端用 `new Audio(blobUrl)` 排队播放。这条路径已经实现，不需要额外处理。

## 常见问题

- **页面能开但 `/api` 404**：说明只起了 Vite、没起 Hono，或者隧道指向了 5173。隧道要指 `8787`。
- **模型加载不出来**：`/live2d/*` 必须由同一个 host 提供。用 Tunnel 时确认 `apps/web/dist` 里有
  `live2d` 目录（`npm run build` 会把 `public` 拷过去）。
- **没有声音、但控制台没有报错**：先看 设置 → 语音 里"服务端语音"是否可用；
  不可用时会自动退回系统语音，而某些桌面浏览器没有中文音色。

---

## 离线 App（路线 B）

服务端不打成远程 API，而是和页面一起打进 APK：Hono 的 `createApp` 跑在 Web Worker 里，
数据库用 `@sqlite.org/sqlite-wasm` 存在手机的 OPFS 中。手机不需要连接电脑。

### 分层

| 位置 | 桌面 | 手机 |
|---|---|---|
| 入口 | `apps/server/src/index.ts`（`@hono/node-server`） | `apps/server/src/phone/worker.ts`（Web Worker） |
| 数据库 | `openDatabase()`，`node:sqlite` 文件 | `openOpfsDatabase()`，sqlite-wasm + `opfs-sahpool` |
| 附件 | `attachments/store.ts`，`node:fs` | `attachments/opfs.ts` |
| 语音 | `speech/desktop.ts`（Azure / Edge） | `speech/phone.ts`（第三方 HTTP `/audio/speech`，可选） |
| 配置 | `.env`，`env.ts` | 设置 → 模型，存 localStorage，启动时送给 Worker |

`createApp`、`CharacterHub`、所有 store、schema 与迁移、prompt、生活模拟、记忆抽取
都是同一份代码；两个入口的区别只在上面这几格。

### 请求怎么走

`apps/web/src/lib/worker-fetch.ts` 在页面加载时替换 `window.fetch`，凡是 `/api/` 开头的请求
都转给 Worker，`lib/api.ts` 不需要改动。三条规则来自真机验证，不要"简化"：

1. `Request` 不能结构化克隆给 Worker（`DataCloneError`），所以拆成 method/url/headers/body，
   body 用可转移的 `ArrayBuffer`。
2. 中止要同时 abort 请求信号（聊天路由轮询它）和取消响应流（只有它才会触发 Hono 的 `onAbort`）。
3. 调用方依赖 `AbortError` 判断"回复被停下"，中止前后都要按这个语义返回。

### 构建

一条命令出 APK（需要 **Node 24+**、JDK 17+、Android SDK 和已加进 PATH 的 `adb`；Capacitor CLI
在 Node 22 上会直接报 `requires NodeJS >=24.0.0`，用 `nvm use` 切到仓库 `.nvmrc` 写的版本）：

```bash
cd apps/web
npm run android:apk
# 产物：apps/web/android/app/build/outputs/apk/debug/app-debug.apk
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

`android:apk` = `build:phone`（`vite.phone.config.ts` → `dist-phone`）+ `cap sync android`
+ `./gradlew assembleDebug`。只想同步网页产物不进 Gradle 时用 `npm run android:sync`。

两个入口文件是分开的：`index.html` 两边都写 `/src/main.tsx`，手机配置把这个路径 alias 到
`main.phone.tsx`（会启动 Worker），桌面构建用的 `main.tsx` 里没有任何 Worker 引用。这不是
整洁癖——Rollup 会顺着 import 把可达的 chunk 全打进去，Worker 会拖进整个 Hono 服务端和
`node:sqlite`，浏览器构建直接失败（CI 就是这么红过一次）。运行时的 `if (phone)` 挡不住
打包器，只有"压根没有这个 import"才挡得住。

产物里有 `worker-*.js`（服务端 + 路由）、`sqlite3-*.wasm`（860 KB）、页面资源，
以及 `public/live2d` 里留下的模型。**Live2D 模型是体积大头**：现在 `public/live2d` 共 48 MB，
部分模型在 `.gitignore` 里，只有本机有。

Gradle 首次运行需要下载 591 MB 的分发包。本机已缓存在
`~/.gradle/wrapper/dists/gradle-9.8.2-all/`，用 `--offline` 可直接构建；换机器时把
`android/gradle/wrapper/gradle-wrapper.properties` 的 `distributionUrl` 指到能连通的镜像
（本机用的是腾讯镜像，配了 SHA-256 校验），或直接复制缓存目录。

### 已知限制

- 语音默认没有服务端 provider，前端退回浏览器语音。设置 → 模型里填了兼容 OpenAI
  `/audio/speech` 的地址后，`speech/phone.ts` 会注入 `HttpSpeechSynthesizer`，
  `/api/v1/tts` 就能用了；没填时它回 503，前端自动退回系统语音。
- 附件在手机上是 blob URL（`lib/use-attachment-url.ts`），不是可直接分享的服务器链接。
- 聊天背景（设置 → 外观）不经过任何服务端：选中的图片在页面里缩到最长边 1440 像素后，
  以 data URL 存进同一个 localStorage。手机和电脑各自独立，换设备要重新选图；
  清理站点数据会一起清掉。同一页的「显示角色」只控制 Live2D 图层是否绘制，关掉后
  舞台只剩背景，对话、语音和记忆都不受影响。
- 修改 API Key 或接口地址后需要重新打开 App：Worker 在页面加载时已按旧配置启动。
  数据库在 OPFS 里，重开不会丢。设置里的「测试连接」用的是表单里当前填的值，
  不需要先保存。
- 模型接口必须允许 `https://localhost` 这个 Origin（App 内页面的 origin）。DeepSeek 与
  Gemini 的 OpenAI 兼容端点都已实测可用。注意 SDK 默认会加 `x-stainless-*` 遥测头，
  这些头会触发 CORS 预检并被服务商拒绝，所以手机端的模型客户端走
  `phone/provider-fetch.ts` 把这些头剥掉——没有它，设置里的测试能通过、真正的聊天却报
  "Connection error"。
- 键盘弹出时 Android 会缩小布局视口。手机上的 `.app-shell` 宽度因此直接取 `100vw`
  （`@media (pointer: coarse) and (max-width: 560px)`），不能沿用桌面端按 `dvh` 算出的
  9:16 宽度，否则一开始打字整个舞台就会被压成一条窄柱。

### 备份、恢复与历史记录

桌面和手机的 **设置 → 数据** 都有一键导出/导入，不再需要跑脚本（脚本仍可用）。
备份格式 v2 包含：全部对话与消息、记忆与版本、关系、生活模拟、角色状态、
滚动上下文摘要、附件字节（base64），以及浏览器本地的界面设置。
旧版 v1 备份仍可导入；比当前版本新的备份会被拒绝。

导入先读文件并显示条数与冲突预览（多少条已存在），确认后可选：

- **覆盖导入**：在一个事务里替换全部数据。
- **合并导入**：只补缺失行；同一行冲突时保留 `updated_at` 较新的一份。

两种方式导入前都会自动保存一份当前数据的快照；彻底删除聊天记录、清空记忆前
也会先快照。选错文件或导错时，在设置 → 数据点「回滚到自动备份」即可恢复
（只保留最近一份快照）。

历史记录不再受本机 300 条限制：聊天里点「显示更早的消息」按游标分页加载；
设置 → 数据 → 历史记录可全文搜索（FTS5 中文双字词）、按日期跳转、只看收藏。
消息悬停时点 ☆ 可收藏。

### 陪伴感（第五批）

- 语音输入：输入框麦克风按钮，浏览器语音识别转文字，默认留在输入框可编辑，
  可在设置 → 声音开启自动发送；不支持的浏览器会明确提示。
- 主动消息：只基于到期承诺、重要日期和已发生且值得分享的生活事件，
  设置里可关、可选类型、每日上限和免打扰时段；同一条不会重复出现。
- 她今天与共同经历在设置 → 关系查看，只展示已发生的事，不展示未来日程。
- 连续发送多条会排队合并理解；长回复拆成 1~2 个气泡；消息可复制、引用、
  编辑重发、重新生成、删除单条（同步删服务端与待提取任务）。
- Live2D 视线跟随指针、轻触有动作反应、背景随时间变色、模型按角色绑定。
- 候选记忆 30 天未确认自动过期；记忆可编辑敏感级别和有效期；
  基础资料可逐条标记跨角色共享，默认关闭，需手动开启。
