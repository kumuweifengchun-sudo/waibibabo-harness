---
description: "内置的 Obscura 轻量级 AI 浏览器插件，按 Session 隔离运行 `obscura mcp`。"
kind: "package-reference"
---

# @deepseek-ai/dsh-browser-use-obscura

[English](README.md) | 中文

## 概述

通过内置的 Obscura 无头浏览器 MCP 服务器（`obscura mcp`）向模型提供网页导航、页面快照、交互、提取与截图能力，无需安装 Chromium。作为 WSS 随附的可选组合包分发，默认关闭，用户可在侧栏「插件」页自由开启、关闭并在详情页配置代理模式与安全选项。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

在 WSS 桌面端中，打开侧栏「插件」并开启 **AI 浏览器** 开关即可使用内置的 Obscura 二进制。点击卡片进入详情页即可直接调整代理模式（跟随系统代理 / 直连 / 自定义代理）、自定义代理地址、本机与内网访问开关以及反检测模式。

可执行文件按以下顺序解析：`config.executablePath`、`DSH_OBSCURA_EXECUTABLE`、`$DSH_PRIMARY_RUNTIME/dependencies/obscura/obscura(.exe)`、系统 `PATH`。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `proxyMode` | `'system'` | `'system'` 自动读取 Windows/macOS 系统代理与环境变量；`'direct'` 强制直连；`'custom'` 使用 `proxy` 字段（支持热修改） |
| `proxy` | `''` | `proxyMode: 'custom'` 时传入 `--proxy` 的 `http://`、`https://` 或 `socks5://` 代理地址（支持热修改） |
| `allowPrivateNetwork` | `false` | 传入 `--allow-private-network`，允许访问本机与内网地址（支持热修改） |
| `stealth` | `false` | 传入 `--stealth`，启用反检测与追踪器屏蔽（支持热修改） |
| `executablePath` | 自动解析 | 显式指定 `obscura` / `obscura.exe` 路径 |
| `userAgent` | — | 传入 `--user-agent`，覆盖默认 User-Agent |
| `fontDirs` | — | 逐项传入 `--font-dir`，为截图与 PDF 渲染加载字体目录 |
| `toolCallTimeoutMs` | MCP 默认值 | 单次工具调用超时（毫秒） |

-----

<a id="understand-the-implementation"></a>
## 理解实现

Host 半侧通过 `ctx.browserUse.register('obscura')` 占用独占浏览器提供方槽位，并在每个新创建的活动 Agent 上实时读取 `Volatile` 配置（在 `proxyMode: 'system'` 下自动探测系统代理并回退到代理环境变量），通过 `dsh-mcp-client` 启动独立的 stdio `obscura mcp` 子进程。Client 半侧向 `plugins.bundle.config` 注册设置表单，经 `ctx.configForms` 将改动原子写入 profile 补丁，并在下次新建或恢复对话时生效。

-----

<a id="model-experience"></a>
## 模型体验

### 浏览器工具与截图

#### 模型可见内容

开启插件后，新建或恢复的 Session 获得 `mcp__obscura__browser_*` 工具集（导航、快照、Markdown、点击、填表、标签页、Cookie/Storage、JS 执行、网络与控制台诊断、PNG 截图和 PDF）。关闭插件时不注入任何工具或提示词。

#### Token 影响

开启后新增 Obscura MCP 工具 schema；`browser_snapshot` 默认限制输出为 4000 字符，降低单次页面观察的上下文占用。

#### KV Cache 影响

同一 Session 生命周期内工具定义前缀保持稳定；启停插件或修改配置仅影响之后创建或恢复的 Session。

-----

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

- Obscura 为独立 Rust/V8 引擎，不启动真实 Chromium；极复杂的 WebGL、音视频或强人机校验站点兼容性与桌面 Chrome 存在差异。
- 开启、关闭插件或保存配置不接管已经处于活动状态的 Session，仅作用于新建或重新恢复的 Session。
- Windows 与 macOS 的「跟随系统代理」读取操作系统静态 HTTP/HTTPS/SOCKS 代理配置（不含 PAC 自动脚本执行），若未开启静态代理则回退到环境变量或直连。
- Obscura 截图默认不扫描操作系统字体目录；若需在无字体环境下渲染中文截图，需配置 `fontDirs`。
