# Android 应用

用 Capacitor 把前端打包进 APK，直连没有 HTTPS 的主机，例如局域网里的 `ws://192.168.1.5:7717`。浏览器做不到这一点：HTTPS 页面不能连接明文 `ws://`，明文页面又没有安全上下文。能用 HTTPS 时，PWA 就够了。

目前只支持 Android，只构建 debug APK。

## 结构

- 原生工程在 `web/android`，配置在 `web/capacitor.config.ts`，都是 Capacitor 的默认位置。插件的 JS 部分由前端代码引用，依赖只能放在 `web/package.json`，所以不把应用拆成单独的包。
- 与网页是同一份源码。`vite build --mode android` 输出到 `web/dist-android`，不含 Service Worker；`web/dist` 仍只给 daemon 内嵌。`cap sync` 再把它复制进原生工程，并生成 Gradle 的插件列表，生成的文件不提交。
- `inApp`（`web/src/lib/android.ts`）是构建时常量，浏览器版本里不含 Capacitor 的代码。
- 前端随 APK 发布，不从 daemon 加载，因此可能与 daemon 版本不同；握手时的协议版本检查会提示升级较旧的一方。

## 连接

- 页面来源是 `http://localhost`，由应用内部提供，不经过网络。它是安全上下文，又不受混合内容限制，所以不需要放开 WebView 的混合内容设置。来源一变，已配对的主机就会丢失，不要改。
- 应用允许明文流量。流量和设备凭证不加密，只适合可信的网络。
- `targetSdk` 为 36。从 37（Android 17）起，访问局域网要先由用户授予 `ACCESS_LOCAL_NETWORK`；目标低于 37 时系统自动授予。提高 `targetSdk` 前，要先实现权限申请。
- 设备凭证存在应用的 `localStorage`，不参与系统备份。
- 应用不属于任何一台主机，配对时必须粘贴完整链接。

## 与浏览器的差别

| 部分 | 应用里的做法 |
|---|---|
| 后退 | WebView 把后退交给应用，`CloseWatcher` 收不到。依次为：关闭最上面的弹层、回到上一条历史记录、退到后台 |
| 状态栏图标颜色 | 跟随应用内的主题，不只跟随系统 |
| 粘贴到终端 | WebView 拒绝 `clipboard.readText()`，改用 Capacitor 的剪贴板插件 |
| 外部链接 | 在系统浏览器中打开 |
| 通知 | WebView 没有 `Notification`，尚未实现 |
| 内容安全策略 | 没有服务器发送响应头，构建时写进页面的 `<meta>` |

- 需要 WebView 126 以上（`URL.parse`），过旧时显示 `web/old-webview.html`。
- 退到后台后，系统随时可能挂起应用，连接会断开；回到前台时按游标恢复，与浏览器相同。

## 依赖升级

- `@capacitor/*` 的小版本由 Dependabot 合成一个 PR，因为 `core`、`android`、`cli` 必须一起升级；合并前在手机上试一下连接、后退和粘贴。
- androidx 库的版本用 Capacitor 自带的默认值，随 `@capacitor/android` 更新，不写进 `variables.gradle`。应用直接引用的库写在 `app/build.gradle`，由 Dependabot 更新。
- Capacitor 的大版本、AGP 和 Gradle 手动升级，Dependabot 不会提醒。AGP 和 Gradle 用 Capacitor 当前版本所用的搭配。
- 升级大版本：按官方指南，先升级 `@capacitor/cli`，再在 `web/` 运行 `pnpm exec cap migrate`，然后检查差异：`targetSdkVersion` 会被提高，要改回（见“连接”）；`variables.gradle` 里会重新加入库的版本，要删掉。最后运行 `just check`、`just android` 并在手机上测试。

## 以后

- 通知：系统挂起应用后，本地通知发不出来。要在后台收到，需要前台服务保持连接，或者推送。
- 扫码配对、release 签名与分发。
