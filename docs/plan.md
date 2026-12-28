# pastai 实现方案

omp 的集成开发工具：Go daemon 管理 omp 会话、终端、文件和 git，浏览器前端同时支持 PC 和手机。

调研日期 2026-12-28，基于 omp 19.8.15、paseo `9cb4888`、tern `cdbd31c`。

## 范围

- 平台：daemon 支持 Linux 和 macOS，Windows 以后再说。
- 目前只考虑 omp，不做多 agent 抽象。
- 手机端先做 PWA，不做原生应用。
- daemon 只监听一个 `host:port`，提供 HTTP 和 WebSocket。所有设备都要配对，本机也不例外。
- 前提：浏览器远程访问 daemon 时已经是 HTTPS。证书和反向代理由用户自备，daemon 不处理 TLS。本机可直接用 `http://localhost:<port>`。
- 支持多主机和 Web Push，分阶段实现。

不做：

- 公共中继服务、NAT 穿透、隧道、内置 TLS。用户自己的主机之间可以转发，见“主机中转”。
- 保存会话历史。
- 接管其他 omp 进程正在运行的会话。

## 参考原则

- **UI 设计和架构参考 paseo**：布局、组件规范、交互、术语，以及 daemon 与前端的分层、同步和协议兼容做法。
- **功能尽可能贴合 omp**：命令、审批、`ask`、计划、goal、排队、子 agent、模型选择等，沿用 omp 的语义、名称和默认值。omp 已有的能力直接调用，不另做一套。
- 两者冲突时，功能行为以 omp 为准。paseo 中与“范围”不符的部分不照搬，例如多 agent 抽象、公共中继、自存会话历史。

## 架构

```mermaid
flowchart LR
  UI[Solid 2 PWA] <-->|HTTPS + WebSocket| D[Go daemon]
  D <-->|rpc-ui JSONL| O[omp 每会话一个进程]
  D <--> P[PTY 终端]
  D --> G[git / 文件]
  D --> S[(SQLite 设备与配置)]
  O --> J[(omp 会话 JSONL)]
  D -->|只读：列表与历史| J
```

- **会话历史**：pastai 不保存，也不建持久索引。会话列表和历史消息都由 Go daemon 只读 omp 的会话文件，见“会话列表”和“历史消息”。
- **SQLite**：只存已配对设备、推送订阅、项目和工作区，以及会话的已读和归档状态（以 `sessionId` 为键）。
- **工作区**：一个目录对应一个工作区。会话按文件头里的 `cwd` 归入，所以在 TUI 里创建的会话也能显示。
- **同步**：见“同步与断线恢复”。
- **协议**：Go 类型生成 TypeScript 类型。控制消息用 JSON，终端数据用二进制帧。
- **发布**：单个二进制，内嵌前端静态文件。开机自启用 launchd / systemd 用户服务。

### 同步与断线恢复

- daemon 为每个运行中的会话维护一份实时快照：正在输出的消息、等待回答的审批和 `ask`、排队消息、todo、运行状态。这些内容断线后不能只靠事件缓冲找回。
- 事件编号为 `{epoch, seq}`，只在内存里保留最近一段。客户端带游标重连，能补齐就补发；补不上或 daemon 重启过，就先发历史和快照，再接后续事件。快照带 `seq`，与后续事件之间不留空档。
- 多台设备同时回答同一请求时，第一个生效，其余设备收到“已处理”。omp 撤回请求时，所有设备同步关闭。

## 网络与配对

daemon 等同于远程 shell。除静态文件和配对请求外，所有操作都要求设备已配对，本机浏览器也一样。不设口令。

### 配对流程

1. daemon 每次启动时生成一个随机配对 token（128 位以上），启动输出只有监听 URL，不含 token。`pastai pair` 打印可直接打开的链接 `https://<host>/#pair=<token>`。token 放在 `#` 后面，不会进入代理日志。
2. 新设备打开链接，或手动填入 token。
3. daemon 校验后签发该设备专用的长期凭证，浏览器保存。
4. 之后的连接只用设备凭证，daemon 重启不需要重新配对。

规则：

- 配对 token 只用于配对，daemon 重启后失效。用 `pastai pair` 查看当前 token 或换新。
- SQLite 只存设备凭证的哈希。设备可以在设置里查看和撤销，撤销后立即断开。

### 监听

- 默认监听 `127.0.0.1`，由同机的反向代理转发。代理在其他机器上，或需要接受主机中转时，再改监听地址。
- 不按来源 IP 给本机免配对：同机反向代理转发的外部请求，来源也是 `127.0.0.1`。
- `pastai pair` 除 HTTPS 链接外，也打印本机链接 `http://localhost:<port>/#pair=<token>`。它与启动时显示的 URL 同源，因为浏览器按源保存设备凭证。

### 连接与认证

- 除静态文件外，所有操作都走同一条 WebSocket，包括配对和附件上传。这样跨主机不需要 CORS，中转也只需转发一条连接。
- 不用 cookie。WebSocket 在第一条消息里认证或配对，此前不处理其他消息。访问控制靠设备凭证，不靠 `Origin`。
- 所有数据共用一条连接，因此附件、文件和终端数据要分块并限流，审批和对话优先发送。发送积压超过上限的慢客户端单独断开，重连后按游标恢复。

### 多主机

- 前端保存主机列表，每台主机单独配对，凭证分开保存。
- 主机、工作区、会话的标识从第 1 期起就带 `hostId`，避免以后重构。
- 每台主机可选“直连”（默认）或“经某台已添加的主机中转”。
- 直连要求目标主机有自己的 HTTPS 地址，因为 HTTPS 页面不能连接明文 `ws://`。
- 前端可能比远端 daemon 新或旧，握手时交换协议版本和能力列表。

### 主机中转

用于目标主机只有明文 `ws://` 地址的情况。添加主机时选择一台已添加的主机 A，目标主机 B 的流量由 A 转发。

```mermaid
flowchart LR
  UI[浏览器] -->|wss| A[主机 A]
  A -->|ws| B[主机 B]
```

1. 浏览器连接 A 的中转入口，先用 A 的设备凭证认证，再给出 B 的地址。
2. A 连接 B 的监听端口，成功后原样转发两个方向的数据，不解析内容。
3. 浏览器在这条连接里与 B 配对或认证。B 看到的是浏览器这台设备，不是 A。

- B 的地址由 A 去访问，填 A 能连通的地址，例如 B 的局域网 IP。B 要监听该地址。
- 只转发一跳，且只连接 pastai 的 WebSocket 入口。A 不保存 B 的地址和凭证。
- A 能看到 B 的全部流量和设备凭证，A 与 B 之间是明文。只应选择自己信任的主机，并在可信网络中使用。界面上要提示。
- A 离线时，经它中转的主机也连不上，界面要标明原因。
- 在 A 上撤销设备，会同时断开该设备经 A 的所有中转连接。
- Web Push 由 B 直接发出，不经过 A。

### Web Push

- 触发：需要审批、`ask` 等待回答、本轮结束、出错。用户可以分别开关；页面在前台时不推送。
- 推送内容只含主机、会话标题和事件类型，不含代码或对话正文。点击后打开对应会话。
- daemon 需要能访问浏览器厂商的推送服务。
- iOS 需要先把网页添加到主屏幕。
- 一个 Service Worker 注册只能有一个推送订阅，并绑定一把 VAPID 公钥。为了多主机共用，由前端生成 VAPID 密钥对，配对后交给每台主机。此设计尚未验证。

## omp 集成

每个活动会话对应一个 `omp --mode rpc-ui` 进程，用官方 Go SDK `github.com/can1357/oh-my-pi/sdk/go/omp-rpc` 通信。

### 为什么用 rpc-ui

用 Go SDK 连接本机 omp 和本地假模型的实测结果：

| | `rpc` | `rpc-ui` |
|---|---|---|
| 模型可用 `ask` 工具 | 否 | 是 |
| `ask` 表单请求、回答、模型收到结果 | 不适用 | 通过 |
| `messageUpdates: "delta"` 增量流 | 通过 | 通过 |

### SDK 用法

- `LaunchOptions` 写死 `--mode rpc`，不使用它。自己构造 `exec.Cmd` 后传给 `omprpc.Start()`。
- `SetEventFilterCommand` 没有 `messageUpdates` 字段，用 `client.Call()` 发送原始的 `set_event_filter`。
- `Frames()` 的缓冲没有上限，必须持续读取。
- 解码失败或未知的帧以 `UnknownNotification` 到达，记录日志，不中断会话。
- SDK 只有伪版本，在 `go.mod` 中锁定，随 omp 升级一起验证。

### 进程生命周期

- 实测就绪约 0.55 秒，空闲进程约占 364 MB 内存，必须回收。
- 收到 `session_settled` 且空闲 10 分钟后停止进程，下次发消息时恢复会话。
- `prompt_result` 只表示本轮结束，后台任务仍可能唤醒 agent，不能据此回收。
- 启动进程前用 `omp session lease` 检查占用。其他 omp 正在使用时，提示“正在其他地方使用”，历史仍可查看，但不能发消息。
- 只在需要时启动进程，例如发消息、改模型。查看历史不启动进程。
- **恢复会话**：先启动 omp，再用 `switch_session` 打开会话，不用 `--resume`。实测会话原来的模型不可用时，`--resume` 会直接退出；`switch_session` 只返回错误，让用户选择模型后带 `provider` 和 `modelId` 重试即可打开。
- **运行环境**：launchd / systemd 不加载用户的 shell 配置。启动 omp 和终端前，daemon 先解析登录 shell 的环境，否则可能缺少 `PATH` 和 API key。
- **daemon 退出**：omp 进程随之退出，运行中的任务中断。再次打开时显示“已中断”，由用户点“继续”，对应 RPC 的 `resume`。不自动继续。已用假模型测通。

### 会话标识与标签页

直接用 omp 的 session ID 作为会话的固定标识（多主机时为 `hostId + sessionId`），不另设 pastai 自己的会话 ID。一个会话对应一个标签页。

- **ID 变化就是新会话。** fork 等产生新 ID 时，打开新标签页并切换过去；原标签页保留，仍指向原会话。
- **进程跟随新会话。** RPC 的 `fork` 和 `branch` 会让当前进程转到新会话，所以 daemon 把进程改挂到新 ID。原会话变为未运行，下次发消息时再启动进程。
- **fork 只在会话空闲时可用。** agent 输出、bash、压缩等进行中时，omp 会返回 `session_busy`。界面此时禁用 fork；仍收到该错误时提示稍后再试，不自动重试。
- **新建会话**：daemon 先生成 UUID，用 `--session-id` 启动新进程，不在现有进程里切换。标签页从一开始就有固定 ID。
- **不换 ID 的操作留在原标签页**：`/clear`、压缩、改名，以及 `navigate_tree` 在同一文件内切换分支。
- **被动换 ID**：写入时若会话已被其他 omp 占用，omp 会把当前对话转到新文件和新 ID，并发出 `source: "session-persistence"` 的 `notice`。同样打开新标签页，并说明原因；原标签页标为“正在其他地方使用”。
- `fork` 和 `branch` 的应答不含新 ID。会话切换类命令完成后、收到上述 `notice` 后以及每轮结束时，daemon 用 `get_state` 核对 `sessionId`。确认归属前，暂存该进程的事件，避免写进错误的标签页。

### 地址

- 地址跟随当前聚焦的会话：`/h/<hostId>/session/<sessionId>`，没有打开的会话时为 `/`。打开这样的地址会显示该会话；设备尚未配对时，先配对再显示。
- 标签页和分屏仍存在浏览器本地，不写进地址。打开 `/` 时恢复上次的布局。
- 切换到另一个会话会新增一条历史记录，后退会回到上一个会话，已关闭的会重新打开。只在分屏之间移动焦点，或关闭标签页后换到相邻标签页时，只替换当前记录；相邻记录已经是目标会话时，移到那条记录，避免连续两条相同。

### 会话列表

由 Go daemon 直接读取 omp 的会话文件，不启动 omp 进程。omp 的 `/resume` 也是扫描这些文件，但只有终端界面，RPC 没有对应命令。

- 扫描 omp 会话目录下的 `<项目>/*.jsonl`，默认是 `~/.omp/agent/sessions`，也要支持 `PI_CODING_AGENT_DIR`、profile 和 Linux 的 XDG 目录。
- 每个文件通常只读开头 4 KiB 和末尾 32 KiB，取标题、目录、首条消息、修改时间、最后一条消息的时间和状态。末尾没有消息时继续往前读。
- 未读按最后一条消息的时间判断，不看文件修改时间：omp 打开、关闭会话或刷新缓存时也会写文件。
- 同一对话的多个文件按 omp `/resume` 的规则折叠：依据文件头的 `continuationOf` 和自动产生的 `forkTrigger`（`rewind`、`edit`、`retry`）。用户主动 fork 的会话单独显示。折叠只影响列表，不影响已打开的标签页。
- 置顶状态读取 omp 的 `session-pins.json`。
- 结果只缓存在内存里，按文件修改时间和大小判断是否重读。
- 只读，不修改会话文件。改名等操作交给 omp。
- JSONL 是 omp 的内部格式，当前会话头为 `version: 3`。遇到不认识的版本要明确提示，升级 omp 时用样本文件回归。

Go 实现实测：本机 542 个会话首次列出 51 ms，之后只重读有变化的文件，约 3 ms。

不采用：

- `omp read session://`：只列当前项目，最多 30 条，输出为 Markdown 表格。
- 用 Bun 调用 omp 的 `SessionManager`：只安装 omp 二进制的机器没有所需的 npm 包。
- `omp acp`：需要为列表多运行一个进程。

### 历史消息

以 omp 的 entry 为统一格式。磁盘读取和 RPC 读取共用一套 Go 转换代码，生成界面用的消息。

- **没有进程时**：daemon 直接读 JSONL，不启动 omp。
- **有进程时**：用 `get_entries(since)` 增量拉取，并以返回的 `leafId` 为当前位置。返回 `unknown_since` 时全量重取。新会话在首条回复前可能还没有文件，此时也从 RPC 读取。
- **不用 `get_messages`**：它只返回压缩后的上下文。实测一个压缩过的会话有 317 条消息，它只返回 269 条，其中 1 条是压缩摘要。`get_messages_page` 在 agent 运行时还会返回 `session_busy`。
- Go 端按 `parentId` 从当前位置回溯出所在分支。没有进程时，以文件最后一条 entry 为当前位置。
- 分支从哪条消息分开，就在那条消息底部显示 `1/3 < >`，切到所选分支中最新的 entry。没有进程时只切换显示，不启动 omp，启动进程后再用 `navigate_tree` 跟过去；有进程时立即调用，忙碌时禁用。omp 只在写入新 entry 后才把新位置存进文件，所以 daemon 重启后可能回到原分支。
- 用户消息上的“Restart from here”与 omp 的 Esc Esc 一致：用 `navigate_tree` 在同一会话内回到该消息之前，消息的文字和图片替换输入框内容，之后的内容留作分支，不开新标签页。不用 RPC 的 `branch`，它会新建会话。
- 压缩显示为分隔标记，之前的消息仍可查看；`/clear` 之前的内容默认收起。
- 图片以 `blob:sha256:` 引用保存，daemon 按需读取 omp 的 blob 目录。
- 向前端分页发送。末尾不完整的行先忽略，等下次读取；格式版本的处理同“会话列表”。

代价是 omp 修改文件格式时需要跟着适配。

### 会话标题

标题由 omp 生成，pastai 不自己拼标题，也不另存。

RPC 模式会关闭 omp 的自动触发（`PI_NO_TITLE=1`），但生成器仍可主动调用：通过 `prompt` 发送不带参数的 `/rename`。omp 会用自己的标题模型和标题设置生成。

1. 新会话首次出现回复内容后，daemon 检查会话是否有标题，没有就发送 `/rename`。
2. 应答会立即返回，生成在后台进行。完成后 omp 发出 `session_info_update`，daemon 据此更新列表。
3. 如果没有生成标题，每轮结束时再试一次。用户中断会取消生成；内容太少（例如只打招呼）时 omp 会拒绝生成。
4. 有标题之前，界面显示首条消息的开头作为占位，不写入 omp。

- 已用假模型在 `rpc-ui` 下验证：空闲时和 agent 运行时都能生成，不影响当前轮次，也不会成为对话消息。
- `/rename` 会产生 `command_output` 帧。daemon 自动触发的这类输出不显示在对话里。
- 这样生成的标题会被 omp 标为用户命名，之后不会随对话自动更新。界面提供“重新生成标题”和手动改名。

### rpc-ui 做不到的

- `/clear`、`/fork`、`/new` 在 RPC 里不是命令，会被当成普通消息发给模型。daemon 截获后改用 `clear_context`、`fork` 和新建会话。只在 TUI 中存在的命令由 daemon 拒绝并提示。
- agent 的 bash 不使用 PTY。
- 没有 MCP 登录弹窗，也不支持密钥类登录输入。
- 不支持扩展的自定义 TUI 组件。
- 没有 `/schedule`，已排定的任务也不会触发。
- 没有 `/vibe`、`/precise`、`/tan`、`/cleanse`、`/omfg`、`/pause`、`/secrets`、`/skills`、`/settings`、`/setup`、`/extensions`、`/agents` 等只在 TUI 中实现的命令。
- goal 默认不自动继续，需要在 `goal.continuationModes` 中加入 `"rpc"`。

除 goal 外，这些场景用“在 TUI 中打开”处理（第 2 期）：

1. 会话空闲后，停掉它的 RPC 进程，等进程退出并释放占用。
2. 在内置终端里运行 `omp --resume <sessionId>`。此时网页对话只读。
3. TUI 退出后重新读取会话，恢复网页操作。如果用户在 TUI 里切换到了别的会话，原标签页仍指向原会话。

同一时间只有一个进程写会话，避免 omp 把对话转到新 ID。

### bash 命令

bash 卡片默认显示 omp 解析后的命令（即 TUI 的 Pseudo 视图）：一步一行，标出网络、写入、删除等影响，以及每步的退出码和耗时；运行中突出当前步骤。可以切换到原文，复制的始终是原文。审批时只显示原文。

- 解析器在 omp 的原生模块里，没有命令行或 RPC 入口。daemon 用 omp 自带的 Bun（`BUN_BE_BUN=1`）运行一小段脚本来调用它；用包管理器安装的 omp 则用 `bun`。脚本按需启动，空闲 1 分钟后退出，不打开会话。
- 每步的结果来自 bash 结果中的 `details.trace`，所以历史会话也能显示。没有 trace 时只解析命令本身。
- 输出末尾写给模型的耗时、退出码和后台任务提示从正文移到卡片底部；工作目录变化和截断说明保留。
- 命令解析用的是 omp 的内部接口，升级 omp 后要重跑 `TestCommandView`。调用失败时显示原文。

### 输入预测

输入框沿用 omp 的两种预测，灰字显示在光标后：Tab 或右方向键采用，不会自动发送。

- **下一条消息**（`composer.predictions`，omp 默认开启）：一轮正常结束后，用当前模型预测用户的下一句话，每轮多一次计费请求。只有打开该会话的页面看到这轮结束、且输入框为空时才请求，每轮最多一次。手机上点输入框右侧的按钮采用。
- **词补全**（`spelling.autocomplete`）：直接调用 RPC 的 `predict_word`。会话没有 omp 进程时，开始打字就会启动它。触屏上不显示，手机键盘自带补全。
- RPC 没有“下一条消息”的入口。daemon 启动时把扩展 `omp-extension.js` 写入数据目录，omp 进程用 `--extension` 加载；daemon 通过内部命令 `/pastai-predict` 触发。扩展直接使用 omp 的提示词和设置。
- 预测结果由 omp 记在会话文件的 `model_usage` 条目里，所以重启后仍在，与 TUI 互通；有新消息后作废。
- 扩展用到 omp 的内部模块，升级 omp 后要重跑 `TestPredictions`。失败时只记日志，不影响对话。

### ask 表单

`ask` 的表单是模型生成的 HTML。前端按白名单解析成自己的组件，不直接插入页面。提交前按表单约束校验，因为 omp 收到不合格的答案会让整次 `ask` 失败。

## 技术选型

| 部分 | 选择 | 说明 |
|---|---|---|
| 框架 | Solid 2.0.6、`@solidjs/vite-plugin` 3、Vite 8 | |
| 组件 / 样式 | Kobalte 2.1.2、Tailwind 4.3 | |
| 虚拟列表 | `@tanstack/virtual-core` + 自写 Solid 2 适配层 | 见下 |
| 编辑器 / 终端 | CodeMirror 6、xterm.js | |
| Markdown | `marked` + DOMPurify | `solid-markdown` 只支持 Solid 1 |
| 图标 | Iconify 的 Tailwind 插件：`@iconify/tailwind4` + `@iconify-json/carbon` | 类名写法 `icon-[carbon--close]`，只打包用到的图标 |
| diff | 自绘 | `@pierre/diffs` 依赖 React |
| WebSocket | `github.com/coder/websocket` | |
| PTY | `github.com/creack/pty` | |
| SQLite | `modernc.org/sqlite` | 免 cgo，便于交叉编译 |
| PWA | `vite-plugin-pwa` 2 | |
| Web Push | `github.com/SherClockHolmes/webpush-go` | |

Solid 2、Kobalte 弹窗、Tailwind 4 已一起构建，并在 Chromium 中验证可用。

### 虚拟列表

| 方案 | Solid 2 | 聊天流能力 |
|---|---|---|
| `@tanstack/solid-virtual` 3.14.4 | 构建失败，依赖已移除的 `solid-js/store` | 有 |
| `virtua` 0.56.1 | 可用 | 有 `shift`，贴底要自己写 |
| `virtual-core` 3.22.2 + 适配层 | 可用 | 内置 `anchorTo: "end"`、`followOnAppend` |

适配层约 25 行。在 Chromium 中实测：

- 最后一行连续增高 60 次，始终贴底。
- 停在列表中间时，底部增长 20 次，可见行位移 0px。
- 在顶部插入 100 条历史，可见行位移 0px。

官方的 Solid 2 支持见 [TanStack/virtual#1350](https://github.com/TanStack/virtual/pull/1350)，发布后可替换适配层。

## 界面

参考 paseo。

- **PC**：三栏。左侧是工作区，按“待处理 / 工作中 / 完成”分组；中间是可分屏的标签页；右侧是文件和改动。
- **手机（宽度小于 600px）**：中间是对话，左右是抽屉，菜单改为底部面板，终端带辅助按键栏。
- **omp 功能**：审批、`ask` 表单、计划确认、todo、子 agent、排队消息、模型与思考强度、上下文用量、`/` 命令。

界面、CLI 输出和错误信息都用英文，不做多语言切换；日期、时间和数字用浏览器的本地格式，相对时间（`5m ago`）用英文。

从 tern 借鉴功能，不借鉴绘制方式：空闲休眠、待处理状态提示、手机上审批、把选中代码发给 agent。tern 里的 omp 界面由 omp 通过 Surface Protocol 描述、tern 原生绘制，网页端照搬等于重写一套渲染器。

## 分期

进度（2026-12-28）：第 1 期的功能已完成，并在桌面 Chromium 中按 PC 和手机尺寸验证。尚未在真实的 iOS / Android 设备上测试。分屏目前只支持左右并排。

开发前端用 `just dev`：启动一个使用脚本化假模型的 daemon 和 Vite，不需要模型服务，也不接触本机的 omp 会话。

1. **主链路**：daemon、端口监听、配对与设备管理、会话列表和历史、会话创建和恢复、会话标题、流式对话、审批、`ask` 和计划确认、todo、排队消息、模型与思考强度、上下文用量、`/` 命令、断线恢复、PC 和手机布局、可安装的 PWA。
2. **开发工具**：终端、“在 TUI 中打开”、文件、git diff、worktree、选中代码发给 agent。终端参考 paseo 放在独立进程，daemon 重启后不丢。
3. **通知与多主机**：先做 Web Push，再做主机列表、直连、主机中转、跨主机的会话汇总和推送。
4. **omp 深度功能**：子 agent、goal、分支树总览（消息上的分支切换已完成）。

第 1 期验收：

- 手机锁屏再打开，不丢消息。
- 杀掉 daemon 再启动，已配对设备无需重新配对；历史完整，中断的会话显示“已中断”并能继续。
- 查看历史会话不启动 omp 进程；压缩过的会话能看到压缩前的消息。
- 审批等待期间断线重连，请求仍在；两台设备同时回答时只生效一次。
- 会话原来的模型不可用时，可以换模型后继续。
- 未配对或已撤销的设备，包括本机浏览器，不能访问任何会话、文件或终端。
- 审批和 `ask` 在 PC 和手机上都能完成。

第 2 期验收：

- 会话能切到 TUI 再切回网页，消息完整，session ID 不变。
- 重启 daemon 后，终端里的程序仍在运行。

第 3 期验收：

- 手机锁屏时，任意一台主机上的审批请求都能推送到，点击后打开对应会话。
- 一台主机离线，不影响其他直连主机使用。
- 从 HTTPS 页面经主机 A 使用只有 `ws://` 地址的主机 B，配对、对话和终端都正常。

## 许可

- paseo 是 Apache-2.0，tern 是 MIT。移植代码时保留版权和许可声明。
- 不使用两者的名称和图标。
