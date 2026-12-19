# Aigirl

[![CI](https://github.com/bincopi/aigirl/actions/workflows/ci.yml/badge.svg)](https://github.com/bincopi/aigirl/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

一个本地优先、可扩展的 AI 角色网页应用。包含：

- OpenAI 兼容接口的真实流式聊天
- 服务端逐句合成语音（Edge 免账号），失败时回退浏览器朗读
- Live2D 角色（多模型切换）、表情与口型联动、随时间段变化的问候
- 长期记忆与模型记忆工具：候选记忆、自然语言纠错、SQLite 记忆库
- 长期对话自动上下文压缩
- 关系与好感度、随时间变化的语气
- 动态生活：日程、事件、情绪/精力/压力，离线几天后自动补齐
- 语音、模型、上下文、记忆设置
- 多角色：每个角色有独立的对话、记忆、关系和生活日程，界面内直接切换
- 发送图片和文件：图片交给支持视觉的模型，文本文件内容直接读给她
- 为实时语音、云同步预留的接口和能力开关
- 真正遗忘：删除记忆会清除正文、版本与备份中的明文，并阻止再次提取
- 分层记忆召回（FTS5 全文索引）、时间语义与待跟进、冲突候选与来源跳转
- 历史分页/搜索/收藏，完整备份（附件+设置+摘要）、合并导入与回滚
- 语音输入、主动消息（有事才来）、她今天与共同经历、Live2D 视线跟随
- 角色编辑器与 SillyTavern 角色卡导入导出、模型配置档与连接测试、备用模型
- PDF/DOCX 解析、长文件相关片段召回、图片内容摘要、中文记忆评测集

## 目录

- [环境要求](#环境要求)
- [安装与配置](#安装与配置)
- [运行](#运行)
- [模型接口](#模型接口)
- [角色](#角色)
- [语音](#语音)
- [记忆系统](#记忆系统)
- [Live2D 模型](#live2d-模型)
- [已实现接口](#已实现接口)
- [常见问题](#常见问题)
- [许可](#许可)

## 环境要求

- **Node.js 24 或更高**。记忆库使用 `node:sqlite`，它在 Node 22 上仍是实验特性、
  需要额外启动参数，Node 24 起稳定。版本不符时启动会直接报找不到 `node:sqlite`。
  仓库根目录有 `.nvmrc`，用 nvm 时执行 `nvm use` 即可。
- npm 9+（随 Node 一起安装即可）。
- 现代浏览器；Live2D 需要 WebGL。

## 安装与配置

```bash
npm install
cp .env.example .env        # Windows PowerShell: Copy-Item .env.example .env
```

编辑根目录 `.env`，最少只需要填模型接口：

```dotenv
OPENAI_API_KEY=你的密钥
OPENAI_BASE_URL=https://api.openai.com/v1
OPENAI_MODEL=gpt-4o-mini
```

其余配置项（上下文压缩、记忆提取、语音、监听地址）保持默认即可，说明都写在
`.env.example` 的注释里。几个常用的：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` | `8787` | 服务端端口 |
| `HOST` | `127.0.0.1` | 监听地址。非本机地址必须同时设置 `ACCESS_TOKEN` |
| `ACCESS_TOKEN` | 空 | API 访问口令，至少 8 个字符；在设置里填写同一口令 |
| `CHARACTER_ID` | `mai` | 请求不带角色头时使用哪个角色 |
| `TTS_PROVIDER` | `auto` | `auto` / `edge` / `azure`，见下方「语音」 |
| `OPENAI_PROXY_URL` | 空 | 可选 HTTP(S) 代理，国内访问 Google 时需要 |

API Key 只在服务端使用，不会发到浏览器。

## 运行

开发模式（服务端 + 前端热更新）：

```bash
npm run dev
```

打开 <http://localhost:5173>。

生产模式（先构建，再由服务端同源托管页面和接口）：

```bash
npm run build
npm run start -w @aigirl/server
```

打开 <http://localhost:8787>。构建产物在 `apps/web/dist`，服务端会用
`WEB_DIST_DIR`（留空则自动使用该目录）托管它。

> 手机上打开、公网访问（Cloudflare Tunnel、局域网、APK 外壳）见
> [`docs/mobile.md`](docs/mobile.md)。

## 模型接口

把 `OPENAI_BASE_URL` 改成任意 OpenAI 兼容地址即可（OpenAI、DeepSeek、通义、
自建网关等）。

### Google AI Studio

```dotenv
OPENAI_API_KEY=你的_Google_AI_Studio_Key
OPENAI_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai/
OPENAI_MODEL=gemini-4-hydrogen
OPENAI_PROXY_URL=http://127.0.0.1:7890
```

`OPENAI_PROXY_URL` 可选；国内网络直连 Google 失败时需要填本机代理地址。还要在
网页设置 → 模型里清空“模型名称覆盖”，否则浏览器保存的旧模型名会覆盖 `.env`。

## 角色

仓库自带一个角色：

- `mai`（默认）：樱岛麻衣，演员，Live2D 舞台。

每个角色有自己的一套记忆、关系、生活日程和对话记录（`memory.db` 里按
`character_id` 分开），浏览器端也按角色分 localStorage 槽位，切换不会串数据。

界面里点舞台左上角的名字就能切换角色，会打开设置 → 角色页。切换只影响当前浏览器，
不需要重启服务端；请求通过 `X-Character-Id` 头带上角色 id，所以两个标签页可以分别
和不同角色聊天。

### 添加自己的角色

角色卡默认写在 `packages/shared/src/character.ts`。不想改仓库、或者角色里包含
私人内容时，把角色放进本机文件即可：

1. 新建 `apps/server/src/character/characters.local.ts`（已在 `.gitignore` 里）：

   ```ts
   import type { CharacterCard } from '@aigirl/shared'
   import { EMOTIONS } from '@aigirl/shared'

   const CARD: CharacterCard = {
     id: 'mycard',                 // 唯一 id，也是存储分区键
     name: '名字',
     nameEn: 'Name',
     tagline: '一句话介绍',
     greeting: '默认开场白',
     systemPrompt: '完整人设与规则……',
     emotionSlots: EMOTIONS,
     avatar: { kind: 'tachie', requiresTransparentImage: false },
     hourlyGreetings: { morning: '早', noon: '中午了', afternoon: '下午好', evening: '回来了？' },
   }

   export const LOCAL_CHARACTERS: readonly CharacterCard[] = [CARD]
   ```

2. 需要非演员的作息时，再新建 `apps/server/src/character/life-presets.local.ts`
   并导出 `LOCAL_PRESETS`（结构见 `LifeTemplateSet`），在角色卡里写
   `lifePreset: 'office'` 或 `lifeTemplate` 直接内联。

服务端启动时会加载这两个文件；文件不存在（公开克隆、CI）时只服务内建角色，
不会报错。

## 发送图片和文件

聊天框左下角的回形针可以选择图片或文件（单条最多 4 个，每个不超过 12 MB）。

- 文件先上传到服务端 `data/attachments/<角色 id>/`，消息里只保存 id、文件名、
  类型和大小；浏览器 localStorage 不会因为图片被撑爆。
- **图片**：最新一条消息里的图片会以 base64 交给模型。需要模型本身支持视觉
  （`gpt-4o`、Gemini 等）；不支持时她会直接说看不到，而不是编造内容。
- **文本文件**（`txt / md / json / csv / 代码` 等）：内容会被内联进这一轮请求，
  最多 6000 字符，超出部分注明已省略。
- 其他二进制文件（`pdf / docx / zip` 等）只把文件名告诉她，不会解析内容。
- 历史消息里的附件只保留文件名，不会每次都重发字节。

## 重发失败的消息

回复没有送达（网络断开、模型报错、中途手动停止）时，最后一条消息下面会出现
「重发」按钮。重发沿用同一条消息，不会在聊天记录里再插一条；服务端按消息 id
覆盖写入，所以即使重试也不会让对话历史里出现两份相同的话。

只允许重发最后一条：更早的消息已经作为后续对话的上下文被模型看过，再发一遍正是
“她以为你重复发了好几遍”的来源。

## 长期对话与上下文压缩

外部模型本身不会记住上一轮请求。应用会把上下文分成三层：

- 人物设定、全局规则和长期记忆索引。
- 较早对话生成的滚动摘要。
- 最近 `KEEP_RECENT_MESSAGES` 条原文消息。

预计输入超过 `CONTEXT_BUDGET_TOKENS` 时，服务端会先整理较早对话，再调用模型。
摘要保存在浏览器本地，完整聊天记录仍保留在界面中。设置里的“上下文”页可以查看
摘要、token 估算、已整理条数，也可以手动整理或清空摘要。

摘要生成时会顺手提取最多 3 条稳定事实写入候选记忆；密码、API Key、住址等敏感
信息会被过滤。`SUMMARY_MODEL` 留空时使用当前聊天模型。

## 时间感知

每次请求都会注入真实时间上下文：

- 当前时间、星期和当前时段（上午、下午、深夜等）。
- 上次聊天时间，以及距离上次聊天多久。
- 每条历史消息的真实发送时间。

模型会据此判断事情是否已经发生。例如当前是中午，用户说“下午三点要面试”，
她不能提前问面试结果；只有当前时间晚于三点，才可以当作已经发生。跨天时也不会
把昨天的事说成今天。

## 关系与好感度

关系从 `55/100（亲近）` 开始，分为疏离、熟悉、亲近、恋人、深度亲密五个阶段。
好感度只随有意义的互动缓慢变化，每轮最多 ±3，每天最多 ±10。

- 低好感度：语气克制，保持距离，不主动撒娇。
- 亲近阶段：会主动关心，偶尔玩笑，语气开始变软。
- 恋人阶段：更温柔，偶尔撒娇，允许少量语气词或一个轻量 emoji。
- 深度亲密：更自然主动，但不控制、不索取、不情绪勒索。

聊天页面左上角会显示关系阶段和好感度，设置里的“关系”页可以查看阶段说明和最近变化。
回复会统一清理空行；短回复保持一段，长回复最多单换行。emoji 不会进入 TTS 朗读。

## 记忆系统

长期记忆保存在 `data/memory.db`（SQLite）。旧版 `data/memory.json` 会在首次启动时
自动迁移一次。

- 每条记忆有类型、等级（L0–L3）、置信度、重要性、稳定性、来源消息和版本。
- 事件、状态和承诺类记忆在索引中带来源日期，避免过一天后把旧计划当成未来。
- 聊天结束后自动提取候选记忆；涉及身份、关系、边界、承诺或敏感信息时，需要你在
  “记忆”页确认后才会参与回答。
- 自然语言纠错会保留旧版本，并把旧记忆标记为“已纠正”。
- 检索使用结构化过滤、关键词相关度、时间新鲜度、重要性和等级综合评分，只注入
  少量相关记忆。
- 记忆被检索会提升访问次数和稳定性；遗忘只降低检索权重，不直接删除原始记录。

## Live2D 模型

舞台默认加载 `apps/web/public/live2d/haru/haru_greeter_t05.model3.json`。
可用模型在设置 → 模型里切换；清单在 `apps/web/src/lib/live2d-models.ts`，每个模型
自带取景参数。
Cubism Core 由 `apps/web/public/live2d/core/live2dcubismcore.min.js` 提供，并在
`index.html` 中先于 React 入口执行。

- 聊天情绪会驱动眼睛开闭、嘴型、脸红和头部/视线角度。
- 朗读时用 `ParamMouthOpenY` 做口型同步。
- 模型或 WebGL 加载失败时，舞台上会提示到设置里换一个模型。
- 自带的 haru 是 Live2D 官方示例模型，按 Live2D 官方许可使用，保留模型目录下的
  `ReadMe.txt`。其余模型不入库（单个数十 MB，授权各不相同），放到
  `apps/web/public/live2d/<名字>/` 并在清单里加一行即可，设置 → 模型里会出现。

角色默认保持在世界观内，不主动提 AI、程序或 Live2D；结束对话时使用生活化告别，
不用“有事再叫我”这类客服收尾。

## 动态生活 V1

角色会按自己的日程生活：工作、吃饭、休息、社交和突发事件都会随时间推进。
应用关闭几天后再次打开，服务端会从上次时间按天补齐，不需要常驻定时任务。

- `GET /api/v1/life/today`：查看今天的生活切片、日程、状态和最近事件。
- `POST /api/v1/life/advance`：调试用，可传入时间戳补算。
- 聊天时只注入约 300 tokens 的生活背景，未发生的事件结果不会提前出现。

详细设计见 `docs/life-system.md`。

## 常用命令

```bash
npm run dev        # 开发：服务端 + 前端热更新（http://localhost:5173）
npm run build      # 类型检查并构建前端到 apps/web/dist
npm run start -w @aigirl/server   # 生产：服务端托管构建产物（http://localhost:8787）
npm run typecheck  # 三个工作区的类型检查
npm test           # shared + server 的单元测试
npm run lint       # 仓库格式检查（换行、行宽、行尾空白）
npm run check      # lint + typecheck + test，提交前跑这个
```

## 项目结构

```text
apps/web            React + Vite 前端（舞台、聊天、设置抽屉）
apps/server         Hono 服务端、OpenAI 兼容聊天、上下文压缩、记忆、生活引擎
apps/server/src/character   角色卡加载（本地私人卡走 *.local.ts，不入库）
packages/shared     共享类型、内建角色卡、token 估算、表情标记解析
data                本地 SQLite 记忆与原始对话（不入库）
docs                架构、记忆系统、生活系统、手机部署
```

## 已实现接口

- `POST /api/v1/chat`：聊天前按预算自动压缩，并返回 `context-summary` 事件
- `POST /api/v1/compact`：手动整理较早对话
- `GET /api/v1/memory`：读取已确认、候选和历史记忆
- `POST /api/v1/memory`：手动添加或更新记忆
- `POST /api/v1/memory/:id/confirm`：确认候选记忆
- `POST /api/v1/memory/:id/reject`：拒绝候选记忆
- `POST /api/v1/memory/:id/correct`：纠正记忆并保留版本
- `DELETE /api/v1/memory/:id`：彻底遗忘一条记忆，只保留不可读的抑制指纹防止重新提取
- `GET /api/v1/memory/stats`：读取记忆统计
- `GET /api/v1/conversation`：读取服务端保存的最近会话，浏览器本地记录丢失时用于恢复
- `DELETE /api/v1/conversation`：彻底删除当前角色的服务端聊天记录和附件
- `DELETE /api/v1/conversation/:id`：彻底删除指定会话和其附件
- `GET /api/v1/relationship`：读取好感度、关系阶段和最近一次变化
- `GET /api/v1/characters`：角色列表（设置 → 角色页使用）
- `GET /api/v1/health`：返回压缩预算、目标、保留条数、摘要模型和当前语音提供方
- `GET /api/v1/tts/voices`：返回服务器实际能合成的音色列表
- `POST /api/v1/tts`：逐句合成语音，返回 `audio/mpeg`
- `POST /api/v1/attachments`：上传一个文件（multipart `file` 字段），返回附件元数据
- `GET /api/v1/attachments/:characterId/:id`：取回附件原文件

## 语音

回复默认由服务端合成，按句逐个请求：第一句大约一秒出声，后面的在播放时预取。

- **Edge**（默认，免账号）：晓晓、晓伊、小北、小妮、粤语、台湾，以及云希、云扬两个男声。
  这是 Edge 朗读接口实际开放的范围。
- 服务端不可用时自动退回浏览器自带的 `SpeechSynthesis`，不会变成"她不说话了"。

切换和试听在 设置 → 语音。

## 已预留的扩展点

- `GET /api/v1/realtime`：实时语音 WebSocket 入口，当前返回 501
- `RealtimeVoiceAdapter`：App 阶段实时语音适配器
- `AvatarRenderer`：Live2D、VRM、Spine 的统一接口
- `ConversationStore`：本地、服务端或云同步会话的统一接口

更详细的设计见 `docs/architecture.md` 和 `docs/roadmap.md`。
开发过程见 `docs/development-flow.md`。
记忆系统细节见 `docs/memory-system.md`。
手机上怎么打开见 `docs/mobile.md`。

## 常见问题

**启动报 `Cannot find module 'node:sqlite'`**：Node 版本低于 24。升级 Node，
或至少用 Node 22 时加 `--experimental-sqlite`（不推荐，行为可能变）。

**页面能打开但回复报错**：先看服务端日志里的上游错误。`401` 是 Key 或地址不对；
`User location is not supported` 是 Google 的地区限制，换代理节点（美国/日本/新加坡，
香港节点通常不行）；`400 no body` 多数也是地区或模型名不受支持。

**改 `.env` 没生效**：模型名也可能被浏览器保存的“模型名称覆盖”盖住，去
设置 → 模型里清空。端口、`HOST` 这类变量需要重启服务端。

**换角色后看不到之前的聊天**：每个角色有独立的 localStorage 槽位，这是设计如此。
切回原来的角色就会恢复。

**手机打不开**：确认手机和电脑在同一网络，且用 `HOST=0.0.0.0` 并设置
`ACCESS_TOKEN` 启动、访问的是 `http://<电脑 IP>:8787/`，然后在设置 → 模型 →
服务器里填写同一口令。公网访问见 [`docs/mobile.md`](docs/mobile.md)。

**切换角色会看到别人的记忆吗**：不会。服务端所有表都带 `character_id`，浏览器槽位
也按 id 分开。如果确实串了，多半是浏览器残留了旧版本存储，清除站点数据后重开。

## 许可

本项目代码以 [MIT 许可](LICENSE) 发布，可自由使用、修改、分发（包括商用）。

**第三方素材不在此许可范围内**，各自保留原有授权：

- `apps/web/public/live2d/haru/`：Live2D 官方示例模型，按 Live2D 官方样例数据
  许可使用，请保留目录下的 `ReadMe.txt`。模型作者为 Live2D Inc.。
- `apps/web/public/live2d/core/live2dcubismcore.min.js`：Live2D Cubism Core，
  受 Live2D 专有许可约束，仅可与 Cubism 模型配合使用。
- 你自己加入仓库以外的模型，其授权由模型作者决定。

角色设定与人物卡是虚构内容；如你加入基于真人或受版权保护作品的设定，请自行确认
相应权利。


## 版本

当前版本 **0.2.0**。变更记录见 [CHANGELOG.md](CHANGELOG.md)，
记忆评测集见 [docs/memory-eval.json](docs/memory-eval.json)（`npm run check` 会跑）。
手机版构建与备份说明见 [docs/mobile.md](docs/mobile.md)。
