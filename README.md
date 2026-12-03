# pi-gui

pi（[@earendil-works/pi-coding-agent](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)）的 Windows 桌面壳层：Tauri 2 + React 19，会话仍由 pi 自己管理（`~/.pi`），不是另建一套。

## 依赖

| 组件 | 版本要求 | 说明 |
|---|---|---|
| Node.js | ≥ 22 | 桥接进程与前端构建都用系统 node，不随包分发 |
| pi | 1.7.0 及以上 | 需要在 PATH 里，`pi --version` 能跑通 |
| Rust | ≥ 1.77 | 只在构建壳层时需要 |
| WebView2 | 系统自带 | Windows 10/11 |

pi 必须是 npm / pnpm 全局安装（有 `pi.cmd` 与可加载的包目录）。原生 `pi.exe` 安装没有 SDK 入口，桥接无法加载 `RpcClient`。

## 常用命令

```bash
pnpm install          # 安装依赖
pnpm dev              # 起桌面应用（tauri dev，同时拉起 vite）
pnpm dev:web          # 只起前端，浏览器里看布局（IPC 不可用）
pnpm build            # 同步版本号 + 打包
pnpm typecheck        # 前端类型检查
pnpm typecheck:bridge # 桥接层 JS 类型检查
pnpm test             # reducer 事件回归（需要 Node 22 的类型剥离）
```

## 结构

```
ui/src/          前端（React 19 + useReducer）
  components/    Composer / Conversation / SessionList / ExtUi / Picker
  state/store.ts 事件 → 消息树；唯一的状态仓
  lib/ipc.ts     WebView ↔ Rust 的请求响应与事件回放
bridge/          Node 桥接进程（ESM）
  host.js        stdin/stdout JSONL 入口
  pi-session.js  每个会话一个 pi 子进程，包一层 RpcClient
  sessions.js    会话索引 / 改名 / 删除，直接调 pi 的 SessionManager
src-tauri/       Rust 壳层：spawn node、行中继、环形回放、崩溃重启
```

数据通路：`WebView → invoke(bridge_send) → Rust 写 node stdin → 桥接 → pi RPC`，事件反向经 Rust 广播 `bridge://record`，带 seq 便于断线回放。

## 已知边界

- 终端专属的 slash 命令（`/settings`、`/login`、`/reload` 等）在 RPC 协议里没有对应接口，桌面端不提供。
- 扩展的 `/mcp` 之类命令在 RPC 模式只输出文本，不做交互式管理。
- 会话树（`/tree`）的「回到某节点」在 pi 的 RPC 里不存在，桌面端用 `fork` 实现，因此会新建会话文件。
