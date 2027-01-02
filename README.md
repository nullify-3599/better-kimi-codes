# better-kimi-codes

面向 **Kimi Code 桌面端** 的统一插件：把 **用量监控**、**平台聚合**、**增强预览** 三个组件整合进同一个插件 `better-kimi-codes`，由本地管理服务 `127.0.0.1:18930` 统一托管、注入面板、启停组件与检查更新。

所有服务只监听本机 `127.0.0.1`，数据保存在本机，不收集遥测，不上传文件。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

> **验证说明**：当前实际验证环境为 **Windows 11 + Kimi Code 桌面端 + Node.js 24（+ 本机 Microsoft Office）**。本文只把实际执行过的路径写成“已验证”，其余明确标注“已实现，未逐项实测”或“未验证”。macOS / Linux 未在真实设备验证。

## 目录

- [功能一览](#功能一览)
- [仓库结构](#仓库结构)
- [安装](#安装)
- [客户端更新后的恢复步骤（重要）](#客户端更新后的恢复步骤重要)
- [统一控制面板](#统一控制面板)
- [组件说明](#组件说明)
- [性能开销分析](#性能开销分析)
- [端口与数据位置](#端口与数据位置)
- [安全与隐私](#安全与隐私)
- [兼容性与已知限制](#兼容性与已知限制)
- [常见问题](#常见问题)
- [第三方与致谢](#第三方与致谢)
- [许可](#许可)

---

## 功能一览

| 组件 | 功能 | 界面位置 | 本地端口 |
| --- | --- | --- | --- |
| **用量监控** `usage-monitor` | Token 用量统计、会话指标（缓存命中率、上下文占用） | 左侧侧栏「用量监控」面板 + 会话顶部工具栏「本会话」按钮弹层 | `18932` |
| **平台聚合** `workbuddy-links` | 接入 WorkBuddy（国内/国际）、Trae 国内、OpenCode / OpenCode Go、AMD Token Factory；多账号、积分、免费额度、自动签到、模型与上下文挡位、会话级账号切换（账号信号灯：绿=正常、黄=使用中、红=异常）；WorkBuddy 文生图 / 改图（MCP 工具 + OpenAI 兼容图片接口），面板「生图」页可设置全局默认生图 / 改图模型 | 统一管理面板内的侧板图标按钮展开右侧停靠面板 + 输入框账号胶囊；图片工具由 agent 调用 | `18931` |
| **增强预览** `preview-plus` | 替换客户端原生文件引用胶囊，启用扩展名的文件路径黄色荧光笔高亮；点击/右键调用 Kimi Code 原生预览；Office 文件本地打开或转 PDF 预览；Windows「打开方式」列表；显示文件位置；扩展名分组设置侧板 | 统一管理面板内的设置图标按钮展开右侧设置侧板；复用客户端原生预览标签 | `18933` |
| **统一管理服务** `better-kimi-codes` | 注入面板、启停/重启组件、检查更新 | 会话顶部工具栏「better-kimi-codes」图标按钮弹层 | `18930` |

---

## 仓库结构

```text
better-kimi-codes/                   # git 仓库根
├── README.md                        # 本文件（含性能开销分析）
├── CHANGELOG.md
├── LICENSE
├── version.json                     # 统一版本号与各组件版本
├── scripts/
│   ├── install.mjs                  # 安装 / 卸载插件与面板注入
│   └── release.mjs                  # 版本号、CHANGELOG、commit、tag、push
├── showcase/                        # 本地演示素材（已 gitignore）
└── better-kimi-codes/               # 统一插件本体（安装时复制到 ~/.kimi-code/plugins/managed/）
    ├── kimi.plugin.json             # 插件清单（hooks / commands / skills / interface / mcpServers）
    ├── hooks/ensure-hub.mjs         # 会话事件时拉起管理服务并记录活动会话
    ├── panel/                       # 统一控制面板（会话顶部工具栏按钮 + 弹层）
    ├── scripts/
    │   ├── install-panel.mjs        # 向 Kimi Code desktop-dist 注入 loader 与面板资源
    │   └── apply-update.mjs         # 客户端内一键更新脚本
    ├── server/                      # 管理服务 127.0.0.1:18930（托管、启停、更新）
    └── components/
        ├── usage-monitor/           # 用量监控（18932）
        │   ├── lib/collect.mjs      # 会话日志增量解析与汇总缓存
        │   ├── server/server.mjs    # 只读 HTTP 服务
        │   ├── panel/               # 左侧面板 + 会话顶部「本会话」弹层
        │   ├── bin/summary.mjs      # 命令行摘要
        │   └── README.md
        ├── workbuddy-links/         # 平台聚合（18931）
        │   ├── bridge/              # 模型转发桥 + provider + 签到 + OAuth + 图片生成（含 opencode.mjs）
        │   ├── mcp/image-server.mjs # 生图 / 改图 MCP 服务（WorkBuddy 媒体模型）
        │   ├── panel/               # 右侧停靠面板 + 输入框账号胶囊 + 模型浮层装饰
        │   └── README.md
        └── preview-plus/            # 增强预览（18933）
            ├── bridge/              # 路径解析、Office 转换、打开方式、设置（含 assoc.ps1）
            ├── panel/               # 高亮替换 + 设置侧板
            └── README.md
```

---

## 安装

```sh
git clone https://github.com/nullify-3599/better-kimi-codes.git
cd better-kimi-codes
node scripts/install.mjs
```

安装脚本执行：

1. 清理旧版三个独立插件（`usage-monitor` / `workbuddy-links` / `preview-plus` 的托管副本、`installed.json` 注册与运行中的旧服务）；
2. 复制 `better-kimi-codes/`（含 `components/` 下三个组件）到 `~/.kimi-code/plugins/managed/better-kimi-codes/`；
3. 在 `~/.kimi-code/plugins/installed.json` 中只注册 `better-kimi-codes`；
4. 在 `better-kimi-codes/components/workbuddy-links` 下执行 `npm install --omit=dev --no-audit --no-fund`（失败时回退 `--legacy-peer-deps`）；
5. 执行 `better-kimi-codes/scripts/install-panel.mjs`：把统一 loader 与各组件面板资源复制到 Kimi Code 的 `desktop-dist`，在 `index.html` 注入 `/kcph/loader.js`；
6. 启动管理服务 `127.0.0.1:18930`（检测到 Kimi Code 进程时带 `--watch-pid`，随客户端关闭退出）。

完成后在 Kimi Code 窗口按 **Ctrl+R** 重载客户端。原有账号、积分、设置与 Office 转换缓存位于 `~/.kimi-code/` 下的独立目录，升级不会丢失。

### 常用参数

```sh
node scripts/install.mjs --app "D:/Apps/Kimi Code"  # 指定 Kimi Code 客户端目录
KIMI_CODE_DESKTOP_DIST=/path/to/desktop-dist node scripts/install.mjs
node scripts/install.mjs --skip-panel               # 只复制插件与注册，不注入界面
node scripts/install.mjs --skip-deps                # 跳过 npm install
node scripts/install.mjs --no-start                 # 不自动启动管理服务
node scripts/install.mjs --uninstall                # 卸载面板注入、插件副本与注册
```

---

## 客户端更新后的恢复步骤（重要）

Kimi Code 客户端更新会覆盖 `desktop-dist` 中的面板注入文件。更新后按以下顺序处理：

1. 重新注入面板：

   ```sh
   cd "$HOME/.kimi-code/plugins/managed/better-kimi-codes"
   node scripts/install-panel.mjs
   ```

2. 在主窗口按 `Ctrl+R`，恢复主窗口的「better-kimi-codes」按钮与各面板。
3. **模型选择浮层**是独立常驻窗口，`Ctrl+R` 不会刷新它。需要**完全退出 Kimi Code 再重新打开**（不是只按 `Ctrl+R`），让浮层窗口重新加载带 `overlay-helper.js` 的 `browser-overlay.html`，模型选择面板的布局修复才会生效。

---

## 统一控制面板

入口：Kimi Code 桌面端会话顶部工具栏的「better-kimi-codes」图标按钮。点击弹出面板：

- 顶部显示名称 `better-kimi-codes`、纯文本版本号与 GitHub 图标链接、SVG 关闭图标。
- 更新区：检查更新；发现新版本后显示「更新到 vX.Y.Z」；已是最新版本时只显示「已是最新版本」。
- 每个组件卡片：
  - 第 1 行：图标、插件名称、紧跟名称右侧的纯文本版本号（11px，无胶囊底框）、启用开关；
  - 第 2 行：平台聚合 / 增强预览提供纯 SVG 入口图标按钮（位于图标下方对齐），右侧为「重启组件」按钮。
- 在管理面板内点击组件的展开/收起入口时，管理面板保持开启；右侧侧板伸缩时管理面板位置随按钮平滑过渡（180ms）。
- 视觉规范：纯色扁平按钮（无渐变、无光晕与彩色投影）、统一线性 SVG 图标替代字符符号、纯文本小字版本号与状态、字号收敛为 11/12/13 三档（用量大数字 20px）、统一细滚动条，管理面板样式中提供 `.bkc-skin` 共享设计变量与按钮/输入框/标签/卡片类复用。
- 更新流程：从仓库 `main` 分支读取 `version.json`（GitHub 镜像优先，失败回退 GitHub 原站），下载压缩包，备份当前代码，停止服务并覆盖文件（保留 `node_modules` 与用户数据），必要时重新安装依赖，重新注入面板并重启服务；失败时尝试回滚。

---

## 组件说明

### 用量监控 — `better-kimi-codes/components/usage-monitor`

- 读取 `~/.kimi-code/sessions` 下的本地会话日志（只读）。
- 左侧侧栏「用量监控」面板：**总用量统计**，包含累计 Token、输入、输出、今日、会话数、近 7 天趋势；不包含缓存数据。
- 会话顶部工具栏「本会话」图标按钮弹层：该会话总 Token、输入、输出、缓存命中率、上下文占用（带进度条）。
- 本地服务：`127.0.0.1:18932`（`GET /api/health`、`/api/summary`、`/api/sessions`、`/api/session/:id`）。
- 详见：[components/usage-monitor/README.md](./better-kimi-codes/components/usage-monitor/README.md)

### 平台聚合 — `better-kimi-codes/components/workbuddy-links`

- 六路模型 provider，面板按四个平台分组（另有「生图」页，用于设置默认文生图 / 改图模型）：
  - WorkBuddy：`workbuddy-cn`（国内）、`workbuddy-global`（国际）；
  - Trae：`trae-cn`（国内）；
  - OpenCode：`opencode`、`opencode-go`（OpenCode Go）；
  - AMD Token Factory：`amd`。
- 右侧停靠面板（入口在统一管理面板的「平台聚合」卡片内，图标下方的 SVG 侧板图标按钮；与增强预览设置侧板互斥）：
  - 平台下拉菜单 + 平台内渠道子标签；
  - 「生图」页（平台下拉选择「生图」）：按 WorkBuddy 国际 / 国内分组列出可用文生图与改图模型，点击即设为全局默认模型（保存在桥 `state.json` 的 `imageDefaults`），右侧刷新图标重新读取媒体模型目录，底部提示「只支持 WorkBuddy 渠道」；已保存的默认模型失效时提示将回退渠道默认模型；
  - 账号查看（登录状态、剩余积分；OpenCode Go 显示 5 小时 / 本周 / 本月用量进度；积分行右侧为刷新 SVG 图标按钮，读取中旋转）；账号信号灯：绿色=正常且不繁忙、黄色=有进行中的会话请求、红色=账号异常；
  - 免费模型额度：模型列表、会话模型选择浮层与输入框模型胶囊按当前账号的额度记录标注（额度用完的模型倍率标记显示 `GONE`、模型名为红色，悬停不填充红色背景，悬停提示显示已用百分比与重置时间）；会话模型选择浮层里的免额用尽标记只按当前会话实际使用的账号判断，不会被其它账号的用尽记录误标；
  - 今日签到状态（顶部日历 SVG 按钮：签到 / 签到中 / 已签到 / 签到失败）；
  - 模型列表：搜索、全选 / 全不选、点击行切换启用状态、保存按钮在模型列表下方；倍率统一两位小数，倍率与 `FREE` 右对齐；
  - 上下文控制：WorkBuddy 每模型上下文挡位（200K / 500K / 原生）；Trae 每模型 1M 扩展上下文开关（默认关闭）；
  - `always_thinking`：Trae 渠道模型与没有 Off 档位的 OpenCode 渠道模型不再显示无效的 Off 选项；
  - 登录、刷新令牌、刷新模型、同步到配置等操作。
- 输入框旁账号胶囊：为当前会话绑定实际使用的计费账号；新会话通过待生效账号继承；切换到其它平台账号时会先切换当前会话模型；右侧面板的账号下拉只做状态查看。
- 输入框账号选择面板：按平台分组列出全部渠道与账号；信号灯 绿色=正常且不繁忙、黄色=有进行中的会话请求、红色=账号异常；仅当前选中账号蓝色高亮。
- 账号与模型操作折叠区：「登录」为主按钮整行强调，其余操作（刷新令牌 / 刷新模型 / 同步到配置，Trae 另有浏览器登录 / 无痕登录 / 检测登录）两列等宽排列，奇数个时最后一项自动铺满整行。
- Trae CN 渠道：agent-v3 请求统一以 `X-Harness: 0` 发送，避免上游对 `X-Harness: 1` 的主机 `exec_tools` 能力校验（`Trae code 8000001`）导致部分账号的 DeepSeek 模型请求失败。
- Trae agent-v3 流守卫：上游流在输出中途结束（未收到 `turn_completion` / `done` / `chat_done`）、终止事件被截断、或全部 `tool_call` 都不在本会话工具清单内时，connector 本会静默收尾成 `stop`；桥改为补发 / 改发 `error` 事件（本轮报错可重试）并写 `bridge.log`。同时把模型惯用的 `Task` 工具名映射为本会话的 `Agent`，按会话可用代理类型清单归一 `subagent_type`，并按请求体 `mcp_tool_list` 里 `Agent` 的输入 schema 归一参数（`query` → `prompt`、清掉 schema 外的多余参数、字符串布尔转布尔值）。
- 每日自动签到：桥启动后为 WorkBuddy 国内/国际与 Trae 国内全部账号签到；失败账号当天最多自动补试 3 次（间隔 10 / 30 分钟），状态写入 `state.json`。
- 图片生成（MCP 工具）：`kimi.plugin.json` 注册 MCP 服务 `workbuddy-image`（`components/workbuddy-links/mcp/image-server.mjs`），向 agent 提供 `list_image_models` / `generate_image` / `edit_image`：复用 connector 的媒体模型目录（WorkBuddy 国内 `hunyuan-image-alpha`、`hunyuan-image-alpha-edit`、无水印 `hunyuan-image-v3.0`；国际 `hy-image-3.5`），可通过 `model` 选择模型（工具 schema 动态列出可选值；不传时使用平台聚合面板「生图」页设置的全局默认模型，未设置则按渠道取默认；只传 model 时自动推断渠道），按当前选中账号消耗积分，返回保存到 `~/Pictures/workbuddy-images`（可用 `outDir` 指定）的图片文件路径。面板「生图」页按 WorkBuddy 国际 / 国内分组列出可用模型，点击即可设置全局默认生图 / 改图模型（保存在桥 `state.json` 的 `imageDefaults`）。
- 桥的图片接口：`GET /api/images/models`（含 `defaults`）、`POST /api/images/defaults`、`POST /api/images/generate`、`POST /api/images/edit`（Bearer token）；以及 OpenAI 兼容的 `POST /workbuddy-cn/v1/images/generations|edits`、`POST /workbuddy-global/v1/images/generations|edits`（Bearer token 使用 config.toml 中对应 provider 的 api_key，改图 `image` 为 data URL 数组）。
- 依赖：Node.js 22.19+ 或 24+；`dsh-connect-workbuddy@^5.43.3`、`dsh-connect-trae@^4.20.2`（见 `components/workbuddy-links/package.json`）。
- 本地桥：`127.0.0.1:18931`；`/api/*` 需要本地随机 Bearer token。
- 详见：[components/workbuddy-links/README.md](./better-kimi-codes/components/workbuddy-links/README.md)

### 增强预览 — `better-kimi-codes/components/preview-plus`

- 会话内文件引用高亮：行内 `<code>` 路径使用黄色荧光笔；客户端原生 `.mention-pill`、助手消息中的 `.md-file-link` 以及带 `file://` 绝对路径的本地文件链接统一按扩展名白名单处理——已启用扩展名的改为插件黄色引用（`a.pvpp-file-ref`，支持带目录路径与不含空格的裸文件名），其余（未启用扩展名等）还原为普通文字（`a.pvpp-file-plain`），不再保留客户端原生蓝色链接样式与原生预览入口；裸扩展名列表、版本号、`pre` 代码块、普通代码不标记；纯目录路径不算文件。另以 CSS 兜底中和原生 `.md-file-link` / `.mention-pill` 的蓝色链接样式，并跳过已标记的 `.pvpp-file-ref`。
- 客户端会把消息里已渲染的本地链接原地改写成 `.mention-pill.mention-file`（只改 class、替换子节点，不新增链接节点）；插件在子节点变化时同步重扫其宿主引用元素，保证链接仍被替换为插件样式。
- 点击 / 右键调用 Kimi Code 原生 `panelApi.openFile({ path, line })` 打开文件；Office 文件在检测到本机 Microsoft Office 时直接用本地 Office 打开，否则通过 Office COM / LibreOffice 转 PDF 后原生预览。
- 路径解析：绝对路径 / `~/` → 当前会话 cwd 与当前项目工作区目录 → **会话访问记录消歧**（读取当前会话 `agents/*/wire.jsonl` 的工具调用路径，按最近访问排序；唯一命中直接打开，多个只列出本会话内候选）→ 仅在当前会话目录与当前项目工作区内做有限深度同名查找（不搜索父目录、其它最近项目或全盘；未提供 cwd 时回退到最近打开的一个项目目录）。
- 右键菜单：「打开」「显示文件位置」「打开方式」「复制路径」；Windows 打开方式通过 `SHAssocEnumHandlers` 枚举、`IAssocHandler::Invoke` 打开，过滤脚本宿主并拒绝可执行/系统文件类型；「显示文件位置」强制将资源管理器置前。
- Office 转换缓存：`~/.kimi-code/preview-plus/cache/office/`，键为「绝对路径 + 修改时间 + 大小 + 类型」，最多保留 60 份 / 7 天；源文件被修改过的缓存不参与清理。
- 设置侧板：在统一管理面板的「增强预览」卡片内点击图标下方的滑块 SVG 图标按钮展开（与平台聚合侧板互斥）；顶部搜索框（按扩展名或分组名过滤并自动展开结果），下方 14 组下拉折叠菜单：「文档办公 / 图片设计 / 音视频」默认开启（共 60 个），其余默认关闭——前端代码（13）、Python（3）、脚本与 Shell（8）、后端语言（19）、配置与数据（13）、构建与工程（6）、压缩文件（9）、可执行与库（10）、数据文件（11）、字体文件（5）、3D 与 CAD（10）；展开后分组内提供「全选 / 全不选」，支持逐项勾选与「恢复默认」，修改自动保存（`extensionOverrides` 覆盖表）并立即重新高亮。
- 本地桥：`127.0.0.1:18933`；`/api/*` 需要本地随机 Bearer token。
- 详见：[components/preview-plus/README.md](./better-kimi-codes/components/preview-plus/README.md)

## 性能开销分析

> 数据采集环境：Windows 11 + Kimi Code 桌面端（Electron 45 / 主渲染进程 PID 10972）+ Node.js 24。会话目录 `~/.kimi-code/sessions` 实测共 **700 MB**、13 个活跃会话目录、20 个 `wire.jsonl`（其中 14 个超过 1 MB，当前会话单文件 **50.6 MB**，共约 1 万条 step 记录）。
>
> 采集方式：① 用 `Win32_Process` 在 10 秒间隔内对每个桥/渲染进程采样 CPU 时间差与工作集/私有内存；② 用 Node `fetch` 计时各桥接口响应；③ 在渲染进程内用与插件相同参数的临时 `MutationObserver` 探针统计 5 秒窗口内的 DOM 变更（探针代码已清理）；④ 基准脚本直接调用 `lib/collect.mjs` 测量冷/热解析耗时与堆内存。

### 1. 优化前后关键指标

| 指标 | 优化前 | 优化后 |
| --- | --- | --- |
| 用量监控 `/api/summary`（活跃会话文件刚变动） | 213–238 ms（同步阻塞事件循环） | **4–19 ms** |
| 用量监控 50 MB `wire.jsonl` 追加后重算 | ~235 ms（全量 `readFileSync` + 逐行 `JSON.parse`） | **3–5 ms**（按字节偏移增量解析） |
| 用量监控 50 MB 文件冷解析堆内存 | 134 MB（单文件 RSS 262 MB） | **9 MB（RSS 73 MB，4 MB 分块读取）** |
| 用量监控桥常驻内存 | 316–483 MB | **约 80–87 MB** |
| 用量监控桥空闲 CPU | 1.6–2% | **0.2%** |
| 增强预览 MutationObserver 5 秒窗口记录数 | 55 次回调 / **2239 条**（其中 2231 条为 class 属性） | **6 次回调 / 6 条** |
| 平台聚合桥内存 | 351–481 MB（运行 1.5 小时） | **160–202 MB**（重启后） |
| 统一管理 hub | 68 MB / 0.2% CPU | 68 MB / 0.2% CPU |
| 增强预览桥 | 65 MB / 0% CPU | 65 MB / 0% CPU |

### 2. 各组件当前的开销来源与策略

| 组件 | 桥/服务侧 | 渲染进程侧 | 缓存策略 |
| --- | --- | --- | --- |
| **统一管理 hub** `18930` | `/api/status` 每次对 3 个组件各发一次本机健康检查（900ms 超时）；轮询间隔弹层关闭 6s、打开 3s | `tick` 每 1000ms 检查顶部按钮并更新弹层位置（关闭时仅 `getElementById`）；弹层内容按签名比对后才重建 `innerHTML` | 无（状态为实时数据） |
| **用量监控** `18932` | `wire.jsonl` 按字节偏移增量解析（4MB 分块、保留未完成行、处理 UTF-8 边界）；会话按 `state.json` + `wire.jsonl` 的 size/mtime 签名缓存；`/api/summary` 与 `/api/sessions` 共享快照，汇总按快照签名缓存；解析缓存只留必要字段并设 LRU（wire 64 / session 128） | 左侧面板可见或「本会话」弹层打开且页面可见时每 3s 刷新，否则 15s；`render()` 内容未变不写 DOM；`tick` 每 1000ms | 文件签名 + 汇总快照缓存 |
| **平台聚合** `18931` | 模型转发桥（按需处理请求）；`/api/credits` 缓存 60s；签到调度每 5 分钟检查一次（按天执行、失败退避）；`watch-pid` 每 3s 检测客户端进程存活 | `MutationObserver` 只观察 `.composer` 与 `.model-pill`（每 1.5s 随 composer 重建重绑）；`composerTick` 1500ms（页面隐藏跳过）；`poll()` 10s（状态、积分、签到、会话账号）；账号标签 5 分钟 TTL、会话账号 8 秒 TTL | 积分 60s、账号列表 3s、解析结果按扩展名 60s |
| **增强预览** `18933` | 只读路径解析；Office 转换按需触发；`watch-pid` 每 3s | `MutationObserver` 只观察 `childList + characterData`，回调先按 `.a-msg / .u-turn` 过滤；`childList` 新增节点在回调内同步替换（首帧前完成），仅 `characterData` 走 120ms 防抖；**不监听 class 属性** | 路径解析 15s、打开方式枚举 60s、扩展名设置持久化到 `state.json` |

### 3. 已实施的优化要点

- **用量监控增量解析（收益最大）**：原实现每次刷新都会对活跃会话的 50 MB `wire.jsonl` 做整文件 `readFileSync` + `split` + 逐行 `JSON.parse`，并且 `loadAll()` 每次请求都会克隆全部会话的 steps 并重新排序。改为按字节偏移只读新增字节、4 MB 分块读取、保留未完成行并正确处理 UTF-8 多字节边界；会话摘要与汇总结果按文件签名缓存，未变化时请求为 O(1)。
- **用量监控前端**：3 秒轮询改为仅在面板可见或弹层打开且页面可见时启用，否则降为 15 秒；侧栏 `render()` 增加内容比对，未变化不重写 `innerHTML`（此前每 3 秒重建一次侧栏 DOM，并触发其他插件的 MutationObserver）。
- **增强预览 DOM 监听**：移除整页 `attributes: class` 监听。实测 Kimi Code 客户端自身在空闲/活跃时会以约 485 次/秒重写 `code.inline-code` 的同值 class 属性，旧监听把这些全部收进回调并触发 `markFileRefs`；同时把 `childList` / `characterData` 回调按 `.a-msg / .u-turn` 预过滤，非消息区域（侧栏、弹层等）的变更直接忽略。
- **平台聚合**：把两个整页 MutationObserver 缩小到 `.composer` / `.model-pill` 容器；桥端 SSE 扫描改为单次切片处理行（避免大字符串反复 `slice`），非流式改写直接修改解析对象后再序列化，避免整对象展开复制。
- **统一管理面板**：全局 tick 700ms → 1000ms，减少无意义的 `querySelector` 查询。

### 4. 已知残留开销与说明

- **渲染进程 CPU**：对话进行中主渲染进程空闲采样仍在 11–17% 左右。实测主因是 Kimi Code 客户端自身在活跃回合持续重写 `code.inline-code` 同值 class（约 485 次/秒，5 秒内 2427 次 class 属性变更）；插件侧对此的处理量已从 2239 条/5 秒降到 6 条/5 秒，剩余 CPU 主要来自客户端自身渲染与流式消息更新。
- **流式输出期间**：增强预览仍会收到 `characterData` 变更（经 120ms 防抖合并后才执行补标）；用量监控在对话进行中每 3 秒增量读取活跃会话新增字节（约 3–19ms/次）。
- **平台聚合桥内存**：重启后约 160 MB，长时间运行并代理多次长上下文请求后 V8 堆仍会增长（实测约 200–300 MB）；当前已通过缩小监听范围、SSE 切片优化与避免整对象复制来降低峰值，但 Node 不会主动把已申请的堆内存归还系统。
- **大文件冷启动**：用量监控桥首次启动需完整解析一次全部会话日志（本机 700 MB 数据约 0.6 秒），之后均为增量解析；冷解析使用 4 MB 分块读取，单文件堆内存约 9 MB。
- **轮询频率汇总**：hub 状态 6s/3s、用量监控 3s/15s（自适应）、平台聚合 10s（积分 60s 缓存）、各组件 `watch-pid` 3s。页面不可见时用量监控与平台聚合的面板轮询会暂停或降频。

### 5. 复测方法

```sh
# 接口耗时
node -e "fetch('http://127.0.0.1:18932/api/summary').then(r=>r.text()).then(t=>console.log(t.length))"

# 进程资源（PowerShell）
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -match 'better-kimi-codes' } |
  Select-Object ProcessId, @{n='WS_MB';e={[math]::Round($_.WorkingSetSize/1MB,1)}}, UserModeTime
```

DOM 变更采样可在 Kimi Code 渲染进程控制台（或临时注入脚本）中创建 `MutationObserver(document.body, { childList: true, subtree: true, characterData: true })` 统计 5 秒窗口内的回调次数与记录数（不要包含 `attributes: true`，否则统计的是客户端自身 class 写入）。

---

## 端口与数据位置

| 服务 | 端口（环境变量可改） | 状态 / 数据目录 |
| --- | --- | --- |
| `better-kimi-codes` 管理服务 | `BETTER_KIMI_CODES_PORT`，默认 `18930` | `~/.kimi-code/better-kimi-codes/`（`state.json`、`logs/`、`backups/`、`update/`、`install.json`） |
| 用量监控 | `USAGE_MONITOR_PORT`，默认 `18932` | `~/.kimi-code/usage-monitor/`（只读 `~/.kimi-code/sessions`） |
| 平台聚合 | `WORKBUDDY_LINKS_PORT`，默认 `18931` | `~/.kimi-code/workbuddy-links/`（`state.json`、`credentials/`、`logs/`、`backups/`） |
| 增强预览 | `PREVIEW_PLUS_PORT`，默认 `18933` | `~/.kimi-code/preview-plus/`（`state.json`、`logs/`、`cache/office/`） |

- 所有服务只监听 `127.0.0.1`。
- 面板脚本中的端口与默认端口一致；修改端口环境变量时需要同步调整面板。
- 数据根目录可用 `KIMI_CODE_HOME` 覆盖；各组件状态目录可用 `USAGE_MONITOR_STATE`、`WORKBUDDY_LINKS_STATE`、`PREVIEW_PLUS_STATE`、`BETTER_KIMI_CODES_STATE` 覆盖。

---

## 安全与隐私

- 所有本地服务只绑定 `127.0.0.1`；`better-kimi-codes`、`workbuddy-links` 与 `preview-plus` 的 `/api/*` 需要本地随机 Bearer token，并拒绝非本机浏览器 `Origin`。
- 用量监控服务为只读 `GET` 接口，校验 `Host` 仅为本机回环地址。
- 账号凭据（WorkBuddy / Trae 令牌）、状态、日志、Office 转换缓存只保存在本机 `~/.kimi-code/` 下，不写入本仓库；`.gitignore` 已排除 `node_modules/`、日志、状态与凭据目录。
- 增强预览的 `open-external` 只接受存在的本地文件并拒绝可执行/脚本类扩展名；`open-with` 只接受服务端枚举到的打开方式，拒绝可执行/系统文件类型，并过滤脚本宿主类程序（`wscript/cscript/mshta/cmd/powershell` 等）。
- 更新只从本仓库 `main` 分支下载，校验 `version.json` 与 `better-kimi-codes` 结构；更新前自动备份，失败时回滚。
- 不收集任何遥测数据。

---

## 兼容性与已知限制

- **已实测环境**：Windows 11 + Kimi Code 桌面端 + Node.js 24 + 本机 Microsoft Office。
- **未实测内容**：macOS / Linux 客户端安装与更新流程、LibreOffice headless 转换、无 Office 机器上的 Office 转 PDF 分支、深色模式下部分自定义样式、流式输出时的增量高亮、模型选择浮层更新后的视觉效果（需完全重启客户端后确认）。
- 面板依赖 Kimi Code 当前页面结构（`.chat-header .ch-toggles`、`.composer .model-pill`、原生 `panelApi` 等），客户端大版本更新后可能需要适配并重新注入。
- 默认端口 `18930` / `18931` / `18932` / `18933` 被占用时服务无法启动，请先释放端口。
- 平台聚合的图片生成仅支持 WorkBuddy 国内 / 国际渠道；未指定 `model` 时使用面板「生图」页设置的全局默认模型，未设置则按渠道取默认（国内 `hunyuan-image-alpha` / `hunyuan-image-alpha-edit`，国际 `hy-image-3.5`）。
- 同一会话内访问过多个同名文件时，增强预览仍会弹出候选菜单（仅列出本会话内的匹配，按最近访问排序），无法保证自动选中唯一文件。
- 更新检查与下载使用 Node 内置 `fetch`，默认不读取系统代理设置；网络受限时请开启代理 TUN 模式或手动更新。

---

## 常见问题

**安装后看不到「better-kimi-codes」按钮？**
确认 `node scripts/install.mjs` 已执行并输出「已注入 better-kimi-codes 面板」，然后在 Kimi Code 中按 `Ctrl+R`。如果只执行了 `--skip-panel`，重新执行 `node "$HOME/.kimi-code/plugins/managed/better-kimi-codes/scripts/install-panel.mjs"`。

**Kimi Code 更新后插件不见了？**
重新执行 `install-panel.mjs`，主窗口按 `Ctrl+R`；模型选择浮层需要完全退出并重启 Kimi Code。

**控制面板显示未连接 `127.0.0.1:18930`？**
检查 `http://127.0.0.1:18930/healthz`；在 Kimi Code 会话里发一条消息（触发 UserPromptSubmit hook）或重启 Kimi Code。也可以手动运行：

```sh
node "$HOME/.kimi-code/plugins/managed/better-kimi-codes/hooks/ensure-hub.mjs"
```

**某组件显示已停止？**
在「better-kimi-codes」面板点「重启」。若重启失败，查看对应组件日志：`~/.kimi-code/better-kimi-codes/logs/hub.log`、`~/.kimi-code/workbuddy-links/logs/bridge.log`、`~/.kimi-code/preview-plus/logs/bridge.log`。

**右侧「平台聚合」面板怎么打开？**
点击会话顶部工具栏的「better-kimi-codes」图标打开管理面板，在「平台聚合」卡片内点击名称下方的侧板图标按钮（或再点一次收起）；也可以点侧板右上角的 SVG 关闭图标收起。

**为什么在右侧面板点账号没有切换实际账号？**
右侧面板只做状态查看；实际切换账号请在输入框旁（模型按钮左侧）的账号胶囊里选择。

**模型选择面板布局不对 / 「最近使用」又出现了？**
通常是 Kimi Code 更新后浮层窗口没有加载新的 `overlay-helper.js`。重新注入后完全退出并重启 Kimi Code。

**Trae 会话回答到一半没有报错就停住，或子代理调用反复报参数错误？**
桥的 agent-v3 流守卫会处理这类上游异常：流提前结束 / 终止事件被截断 / 全部工具调用不在清单内时补发 `error` 事件让本轮可重试；模型把 `Agent` 的 `prompt` 写成 `query`、带多余参数等也会在桥里归一到会话的工具 schema。更新到包含该修复的版本并重启平台聚合组件后重试；可查看 `~/.kimi-code/workbuddy-links/logs/bridge.log` 中的 `trae:` 行确认是否有「工具调用适配」或守卫报错记录。

**Trae 报 `429 access_rejected`？**
确认 `better-kimi-codes/components/workbuddy-links` 已安装 `dsh-connect-trae@^4.20.2`，然后重启平台聚合组件。若仍报错，可能是该 Trae 账号当前被上游限流，请在面板切换其它账号或稍后重试。

**Trae 报 `Trae code 8000001 · Exec Tools: exec_tools is not enabled: host capability is unavailable`？**
这是上游对 `X-Harness: 1` 请求新增的主机能力校验。桥已改为对 agent-v3 请求统一发送 `X-Harness: 0`；更新到包含该修复的版本并重启平台聚合组件即可，无需重新登录。

**消息里的文件引用又显示成客户端原生蓝色链接？**
这类引用通常是带 `file://` 绝对路径的本地文件链接，且扩展名未在「增强预览」中启用（例如 `.js`、`.mjs` 默认未启用），插件会将其还原为普通文字。若希望高亮并用插件预览，请在「增强预览」设置侧板里勾选对应扩展名分组。

**Office 文件预览失败？**
确认本机有 Microsoft Office（Windows 已实测）；macOS / Linux 的 LibreOffice 转换分支未实测。缓存位于 `~/.kimi-code/preview-plus/cache/office/`，删除后可重新转换。

---

## 第三方与致谢

- `workbuddy-links` 依赖 npm 上的 `dsh-connect-trae`、`dsh-connect-workbuddy`（MIT，作者 dingminhua）及其 peer 依赖。
- Trae 浏览器 OAuth 协议与多账号思路参考了 `smart-open/TraeWorkAssistant`。
- 会话链接识别思路参考了 `1977807206/kimicode-office-preview`。
- 本项目为个人开源的第三方插件，与 Kimi Code、WorkBuddy、Trae 官方无关；使用相关模型通道时请遵守对应平台的服务条款，风险自负。

## 许可

[MIT](./LICENSE)
