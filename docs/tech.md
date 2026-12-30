# 技术选型

| 部分 | 选择 | 说明 |
|---|---|---|
| 框架 | Solid 2.0.6、`@solidjs/vite-plugin` 3、Vite 8 | |
| 组件 / 样式 | Kobalte 2.1.2、Tailwind 4.3 | |
| 虚拟列表 | `@tanstack/virtual-core` + 自写 Solid 2 适配层 | 见下 |
| 编辑器 / 终端 | CodeMirror 6、xterm.js | 按需加载，不进 PWA 预缓存 |
| 等宽字体 | 系统字体，不打包；优先用已安装的 JetBrains Mono | |
| Markdown | `marked` + DOMPurify | `solid-markdown` 只支持 Solid 1 |
| 图标 | Iconify 的 Tailwind 插件：`@iconify/tailwind4` + `@iconify-json/carbon` | 类名写法 `icon-[carbon--close]`，只打包用到的图标 |
| diff | 自绘 | `@pierre/diffs` 依赖 React |
| WebSocket | `github.com/coder/websocket` | |
| PTY | `github.com/creack/pty` | |
| SQLite | `modernc.org/sqlite` | 免 cgo，便于交叉编译 |
| PWA | `vite-plugin-pwa` 2 | |
| Android 应用 | Capacitor 9 | 见 [android.md](android.md) |
| Web Push | `github.com/SherClockHolmes/webpush-go` | |

Solid 2、Kobalte 弹窗、Tailwind 4 已一起构建，并在 Chromium 中验证可用。

## 虚拟列表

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
