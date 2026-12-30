# omp 集成

每个活动会话对应一个 `omp --mode rpc-ui` 进程，用官方 Go SDK `github.com/can1357/oh-my-pi/sdk/go/omp-rpc` 通信。

## 为什么用 rpc-ui

用 Go SDK 连接本机 omp 和本地假模型的实测结果：

| | `rpc` | `rpc-ui` |
|---|---|---|
| 模型可用 `ask` 工具 | 否 | 是 |
| `ask` 表单请求、回答、模型收到结果 | 不适用 | 通过 |
| `messageUpdates: "delta"` 增量流 | 通过 | 通过 |

## SDK 用法

- `LaunchOptions` 写死 `--mode rpc`，不使用它。自己构造 `exec.Cmd` 后传给 `omprpc.Start()`。
- `SetEventFilterCommand` 没有 `messageUpdates` 字段，用 `client.Call()` 发送原始的 `set_event_filter`。
- `Frames()` 的缓冲没有上限，必须持续读取。
- 解码失败或未知的帧以 `UnknownNotification` 到达，记录日志，不中断会话。
- SDK 只有伪版本，在 `go.mod` 中锁定，随 omp 升级一起验证。

## 进程生命周期

- 实测就绪约 0.55 秒，空闲进程约占 364 MB 内存，必须回收。
- 收到 `session_settled` 且空闲 10 分钟后停止进程，下次发消息时恢复会话。
- `prompt_result` 只表示本轮结束，后台任务仍可能唤醒 agent，不能据此回收。
- 启动进程前用 `omp session lease` 检查占用。其他 omp 正在使用时，提示“正在其他地方使用”，历史仍可查看，但不能发消息。
- 只在需要时启动进程，例如发消息、改模型、显示新会话。查看历史不启动进程。
- **恢复会话**：先启动 omp，再用 `switch_session` 打开会话，不用 `--resume`。实测会话原来的模型不可用时，`--resume` 会直接退出；`switch_session` 只返回错误，让用户选择模型后带 `provider` 和 `modelId` 重试即可打开。
- **运行环境**：launchd / systemd 不加载用户的 shell 配置。启动 omp 和终端前，daemon 先解析登录 shell 的环境，否则可能缺少 `PATH` 和 API key。
- **daemon 重启或崩溃**：omp 进程继续运行，见“supervisor”。
- **完全停止**（`pastai daemon stop`，或 supervisor 退出）：omp 进程随之退出，运行中的任务中断。再次打开时显示“已中断”，由用户点“继续”，对应 RPC 的 `resume`。不自动继续。已用假模型测通。

## supervisor

参考 paseo：supervisor 是父进程，daemon 是它可以随时替换的子进程。paseo 的 supervisor 重启时只保留终端，这里也保留 omp 进程，因为 agent 中断的代价更大。

- `pastai serve` 启动 supervisor，supervisor 再启动 daemon、omp 和终端。它持有 omp 的 stdin 和 stdout 以及终端的 PTY，通过继承的管道与 daemon 收发，不监听网络端口。
- supervisor 不解析 omp 协议，只转发字节，所以升级 pastai 时通常不用换它。两者不兼容时，新 daemon 拒绝启动，并提示先停止再启动。加入终端时连接协议从版本 1 升到 2，所以从更早的版本升级后，要运行一次 `pastai daemon stop` 和 `pastai daemon start`，运行中的会话会中断。
- **接管**：daemon 每处理约 64 KB 输出，就把只存在于内存的状态（正在输出的消息、运行中的工具、待回答的请求、`/btw` 等）交给 supervisor，并注明对应的输出位置；回答请求后和正常退出前也会交一次。supervisor 保留该位置之后的输出。新 daemon 读入状态，再处理保留的输出，所以主动重启和崩溃走同一条路径。
- 位置靠 daemon 在 omp 的帧之间插入标记帧得到，因为 SDK 不提供字节位置。
- 请求 ID 每次启动换前缀，避免把给旧 daemon 的应答当成自己的。
- 还没打开会话的 omp 进程（启动中，或原模型不可用、等待换模型）不接管，直接停止。
- daemon 崩溃后自动重启，间隔从 1 秒逐次加倍到 30 秒；第一次就启动失败则整体退出。新版本启动失败时，omp 进程仍保留，继续重试。
- 管理命令是 `pastai daemon start|restart|stop|status`，通过数据目录里的 `supervisor.sock` 控制。`restart` 沿用原来的命令行参数，重新读取 `config.json`，运行同一路径下当前的二进制。
- 已在运行的 omp 不随 `restart` 升级，空闲回收后再启动时才用新版本。

## rpc-ui 做不到的

- `/clear`、`/fork`、`/new`、`/delete` 在 RPC 里不是命令，会被当成普通消息发给模型。daemon 截获后改用 `clear_context`、`fork` 和新建会话；`/new` 不为当前会话启动 omp。`/delete` 先中断当前轮次，再由 omp 执行 `/session delete`：不要求确认，会话文件由 omp 删除，进程转到新会话，原标签页关闭；只有它是唯一的标签页时，才换成新会话。会话菜单里的“Delete”先弹窗确认，删除方式相同，但不接着开新会话：标签页关闭，进程停止。`/btw` 见[侧问](conversation.md#侧问btw)。只在 TUI 中存在的命令由 daemon 拒绝，网页提示在 TUI 中打开。
- `/close` 是 pastai 自己的命令，关闭当前会话的标签页，会话保留。agent 工作或等待回答时拒绝执行并提示，避免误关；标签页的关闭按钮不受此限制。它由网页直接执行，断线时也能用，此时按最后已知的状态判断。daemon 把它列入补全；还不认识它的旧网页会把它发来，daemon 拒绝并提示刷新，不转给模型。
- agent 的 bash 不使用 PTY。
- 没有 MCP 登录弹窗，也不支持密钥类登录输入。
- 不支持扩展的自定义 TUI 组件。
- 没有 `/schedule`，已排定的任务也不会触发。
- 没有 `/vibe`、`/precise`、`/tan`、`/cleanse`、`/omfg`、`/pause`、`/secrets`、`/skills`、`/settings`、`/setup`、`/extensions`、`/agents` 等只在 TUI 中实现的命令。
- goal 默认不自动继续，需要在 `goal.continuationModes` 中加入 `"rpc"`。

除 goal 外，这些场景用[在 TUI 中打开](terminal.md#在-tui-中打开)处理。
