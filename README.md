# Pi GUI

[pi-coding-agent](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) 的 Windows 桌面GUI。

## 下载

从 [Releases](https://github.com/aspd199/pi-gui/releases/latest) 下载 `pi-gui-v*-win-x64.zip`，解压后运行 `pi-gui.exe`。绿色版无需安装，但仍需满足下方依赖。

## 依赖

| 组件 | 版本要求 | 说明 |
|---|---|---|
| Node.js | ≥ 22 | 桥接进程与前端构建都用系统 node，不随包分发 |
| pi | 1.7.0 及以上 | pi agent核心，不随包分发 |
| Rust | ≥ 1.77 | 只在构建壳层时需要 |
| WebView2 | 系统自带 | Windows 10/11 |

### 依赖安装

Node.js
```
winget install -e --id OpenJS.NodeJS.LTS
```
或
```
nvm install 26
```

pi
```
npm install -g --ignore-scripts @earendil-works/pi-coding-agent
```
或
```
pnpm add -g --ignore-scripts @earendil-works/pi-coding-agent
```

## 注意事项

pi 必须是 npm / pnpm 全局安装版本。 zip 版本没有 SDK 入口，桥接无法加载 `RpcClient`。
