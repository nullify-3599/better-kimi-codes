# workbuddy-links（平台聚合）

把 **WorkBuddy（国内 / 国际）**、**Trae 国内** 与 **OpenCode / OpenCode Go / AMD Token Factory** 的模型接入 Kimi Code 桌面端，支持多账号独立登录、剩余积分、免费额度状态、每日自动签到、模型开关与会话级账号切换。

- 本地桥只监听 `127.0.0.1:18931`，只做模型转发；工具调用与上下文由 Kimi Code 完成。
- Trae agent-v3 上游流在输出中途断开（未收到 `turn_completion`）或工具调用全部不在本会话工具清单内时，connector 会把该轮静默收尾成 `stop`（会话表现为「自己停了」且无报错）；桥在 fetch 出口按 SSE 事件检查原始上游流，两种情况都会在流里补发 `error` 事件并写 `bridge.log`，让本轮报错并可重试，而不是假装正常完成。模型惯用的外来工具名会在守卫里映射回本会话工具（`Task` → `Agent`，`subagent_type` 的 `general-purpose` / `Explore` / `Plan` 等按会话可用代理类型清单归一，工具名大小写不一致也归一），能对应上的调用直接放行。部分模型会把 `Agent` 的 `prompt` 写成 `query`（并多带 schema 外的 `response_language`、把 `run_in_background` 写成字符串），守卫按请求体 `mcp_tool_list` 里 `Agent` 的输入 schema 归一参数：`query` → `prompt`、清掉多余参数、字符串布尔转布尔值，日志写 `trae: 工具调用适配 参数 query→prompt`。
- 六路模型 provider（面板用平台下拉菜单按 WorkBuddy / Trae / OpenCode / AMD Token Factory 四个平台分组，另有「生图」页用于设置默认生图 / 改图模型）：
  - `workbuddy-cn` — WorkBuddy 国内（`/workbuddy-cn/v1`）
  - `workbuddy-global` — WorkBuddy 国际（`/workbuddy-global/v1`）
  - `trae-cn` — Trae 国内（`/trae-cn/v1`）
  - `opencode` — OpenCode（`/opencode/v1`，按量计费，默认仅启用免费模型）
  - `opencode-go` — OpenCode Go（`/opencode-go/v1`，显示 5 小时 / 本周 / 本月用量进度）
  - `amd` — AMD Token Factory（`/amd/v1`，免费模型）

## 界面

### 右侧停靠面板

- **入口已移入统一管理面板**：点击会话顶部工具栏的「better-kimi-codes」图标，在「平台聚合」卡片内点击图标下方的侧板 SVG 图标按钮（纯图标无文字，悬停提示「打开 / 收起平台聚合面板」）展开 / 收起右侧停靠面板；默认收起，展开时挤压主界面并记住展开状态；面板头部的 SVG 关闭图标也可收起。原先顶部工具栏的链路图标按钮已移除。
- 面板背景与 Kimi Code 侧栏背景一致（`--color-sidebar-bg`）。
- 顶部用平台下拉菜单切换「WorkBuddy / Trae / OpenCode / AMD Token Factory / 生图」，平台内再用渠道子标签（国内 / 国际；Trae；OpenCode / Go；AMD）切换，展示：
  - 当前账号与登录状态（有效 / 即将过期 / 已过期 / 登录失效），账号旁信号灯：绿色=正常、黄色=有进行中的会话请求、红色=异常/登录失效；
  - 剩余积分（约 60 秒缓存，点积分行右侧的刷新 SVG 图标按钮强制读取，读取中图标旋转；读取失败会尝试续期一次）；
  - 免费模型额度（模型列表、会话模型选择浮层与输入框模型胶囊按当前账号的额度记录标注：额度用完的模型倍率标记显示 `GONE`、模型名为红色，悬停不填充红色背景，悬停提示显示已用百分比与重置时间）；会话模型选择浮层里的免额用尽标记只按当前会话实际使用的账号判断，其它账号的用尽记录不会误标当前模型；不再显示「免额用尽」文字标签与「将到期」提示；
  - 今日签到状态（顶部签到按钮：日历 SVG 图标 + 状态文字「签到 / 签到中 / 已签到 / 签到失败」，状态变化时带弹出/抖动动画，点击可手动检查 / 重试）；
  - 模型列表、倍率（统一两位小数，如 `0.15×`；`FREE` 与倍率列统一右对齐）、启用开关，以及「登录」「浏览器登录」「无痕登录」「检测登录」「刷新令牌」「刷新模型」「同步到配置」等操作。
- **「当前账号」下拉只做状态查看**：点击账号只切换面板正在查看的账号（显示该账号的积分与状态），不会切换默认账号，也不影响任何会话的实际使用账号。带「默认」标记的是全局默认账号，`✓` 表示当前查看对象。
- **「生图」页**（平台下拉选择「生图」）：选择全局默认的文生图模型与改图模型，按 WorkBuddy 国际 / 国内分组列出当前可用模型（模型名与无水印标记，行样式与交互同「模型与倍率」列表，点击即选中），右侧刷新 SVG 图标重新读取媒体模型目录，面板底部显示醒目的「只支持 WorkBuddy 渠道」提示。未登录的渠道显示「未登录」，保存的默认模型失效时提示将回退渠道默认模型。

### 输入框账号胶囊（实际切换账号的入口）

- 位于输入框模型按钮左侧，为**当前对话**单独指定计费账号：
  - 已有会话按 session id 绑定账号；新会话写入待生效账号（`pendingAccounts`），首条请求到来时继承；
  - 选择其它平台的账号时，会先通过 Kimi Code 应用自身的模型设置把当前会话模型切到该平台，再绑定账号；
  - 下拉按平台（WorkBuddy / Trae / OpenCode / AMD Token Factory）边框卡片分组列出全部渠道与账号（含积分与登录失效标记），平台名为一级标题、渠道与账号名为次级；
  - 每个账号左侧有信号灯：绿色=账号正常且无进行中的请求、黄色=该账号有会话请求正在进行中、红色=账号异常（登录失效/密钥过期等）；仅当前选中账号使用蓝色背景与蓝色文字高亮，其它平台/账号不加蓝色标记；桥通过 `/api/session-accounts` 提供进行中的请求计数（`active`）；
  - 正在跑任务的会话保持自己的绑定账号，不受其他会话或面板查看影响；
  - 绑定账号失效或不存在时，该会话请求返回 409 并提示重选，不会静默换号。
- 桥为被绑定的账号懒创建独立转发通道（每个账号一条本地 shim）。

## 登录与多账号

- **WorkBuddy 国内 / 国际**：使用独立 OAuth 登录，不与 WorkBuddy 桌面端共用 refresh token；每个账号在桥自己的凭据库中独立保存。
- **Trae 国内** 有两种加账号方式：
  - **浏览器登录 / 无痕登录（推荐）**：桥内走 Trae 原生浏览器 OAuth（PKCE + 回环回调 `127.0.0.1:17388/authorize`），为每个账号生成独立合成设备身份（EC P-256 密钥对、15 位 deviceId、32 位 machineId，存于 `credentials/trae/devices.json`，`identitySource: "oauth"`），因此多个账号可同时有效。默认「浏览器登录」复用当前浏览器已登录的 Trae 账号；添加其他账号用「无痕登录」；回环回调收不到时可在面板粘贴登录后的完整回调链接。
  - **检测登录**：采集 Trae IDE 当前登录态。Trae 同一账号为单会话，在 IDE 登录会顶掉桥里的 OAuth 会话，因此 IDE 来源的账号仅在当前登录账号有效，失效后标红「登录失效」并显示上次读数。
- 协议参考 `smart-open/TraeWorkAssistant`；`~/.kimi-code/workbuddy-links/trae-oauth.json` 可覆盖 `clientId / pluginVersion / appVersion / loopbackPort / host` 等常量。

## 每日自动签到

- 桥启动后如果今天还没签到，会自动为 WorkBuddy 国内/国际与 Trae 国内的全部账号执行一次签到（已签跳过）；跨天后自动执行当天签到。
- 失败账号当天最多自动补试 3 次（间隔 10 / 30 分钟），结果写入 `state.json` 的 `checkin` 字段（不保存 token）。
- 接口：`GET /api/checkin/status`、`POST /api/checkin/run`。

## 模型与配置同步

- 模型倍率来自上游目录的 `creditMultiplier`；目录刷新（登录、刷新模型、桥启动）后桥会自动重写 `~/.kimi-code/config.toml` 的模型块，也可点面板「同步到配置」或运行 `node bridge/sync-models.mjs`。
- 模型显示名带消费倍率（如 `DeepSeek-V4.1-Flash · 0.11×`、`Hy4.1 flash · FREE`，其中 `FREE` 在输入框模型按钮中显示为红色）；关闭的模型不会出现在 Kimi Code 模型列表中（保存在 `state.json` 的 `disabledModels`）。
- 修改配置后 Kimi Code 需要 `/reload` 或重启才能显示新的模型名。

## 图片生成（MCP）

- 统一插件清单 `better-kimi-codes/kimi.plugin.json` 注册 MCP 服务 `workbuddy-image`（本组件 `mcp/image-server.mjs`），给 Kimi Code 的 agent 提供三个工具：
  - `list_image_models`：列出 WorkBuddy 国内 / 国际可用于生图 / 改图的媒体模型（只读、不花积分）。
  - `generate_image`：文生图，参数 `prompt`、可选 `provider`（`workbuddy-global` / `workbuddy-cn`）、`model`、`size`（默认 `1024x1024`）、`accountId`、`outDir`。
  - `edit_image`：改图 / 图生图，参数 `prompt`、`images`（本地路径、data URL 或 URL，单张 ≤ 8 MB）、其余同上。
- MCP 服务只与本机桥 `127.0.0.1:18931` 通信：调用 `GET /api/images/models`、`POST /api/images/generate`、`POST /api/images/edit`，下载 / 解码后的图片保存为 `~/Pictures/workbuddy-images/workbuddy-<时间>-<随机>.<ext>`（可用 `outDir` 或环境变量 `WORKBUDDY_IMAGE_DIR` 覆盖），并把文件路径返回给 agent。
- 桥的图片接口同样可直接调用：
  - `GET /api/images/models` 返回两个 WorkBuddy 渠道各自的媒体模型列表、当前账号，以及 `defaults`（面板选择的全局默认 `generate` / `edit` 模型）；
  - `POST /api/images/defaults` 保存全局默认模型（`{ generate?: modelId, edit?: modelId }`，校验模型存在且支持对应操作，空字符串表示清除）；
  - `POST /api/images/generate` / `POST /api/images/edit` 接受与 MCP 工具相同的字段（`edit` 的 `image` 为 data URL 数组）；未传 `model` 时套用面板保存的默认模型，默认模型失效或与显式 `provider` 不符时回退渠道默认模型；
  - OpenAI 兼容形式：`POST /workbuddy-cn/v1/images/generations|edits`、`POST /workbuddy-global/v1/images/generations|edits`，`Authorization: Bearer <config.toml 中对应 provider 的 api_key>`，返回 `{ created, data: [{ url }], model, usage: { credit } }`；未传 `model` 时仅在该 provider 支持默认模型时套用。
- 模型选择：`generate_image` / `edit_image` 的 `model` 参数可选择模型，MCP `tools/list` 会从桥的媒体模型目录动态生成可选值（enum）；国内为 `hunyuan-image-alpha`（文生图）、`hunyuan-image-v3.0`（文生图，无水印，约 11 积分/张）、`hunyuan-image-alpha-edit`（改图）；国际为 `hy-image-3.5`（文生图 + 改图）。不传 `model` 时使用平台聚合面板「生图」页设置的全局默认模型，未设置则按渠道取默认文生图 / 改图模型；只传 `model` 不传 `provider` 时按模型所属渠道推断。
- 模型与计费：实际扣积分以用户所选 WorkBuddy 账号为准，结果里的 `credit` 字段为上游返回的本张消耗；生图后桥会让积分缓存失效，下次刷新重新读取余额。上游把额度用尽映射为 `OUT_OF_CREDIT`，桥接口返回 402；鉴权失败 401、限流 429、参数错误 400。
- 仅 WorkBuddy 渠道支持生图；Trae / OpenCode / AMD 的图片请求返回 404。

## 依赖与安装

- 需要 **Node.js 22.19+ 或 24+**。
- 仓库不包含 `node_modules/`；依赖安装由统一安装脚本完成：

```sh
# 在仓库根目录执行
node scripts/install.mjs
```

安装脚本会复制 `better-kimi-codes`、在 `better-kimi-codes/components/workbuddy-links` 下执行 `npm install --omit=dev`、注册插件并注入统一面板。也可以手动在该目录执行：

```sh
cd ~/.kimi-code/plugins/managed/better-kimi-codes/components/workbuddy-links
npm install --omit=dev --no-audit --no-fund
```

依赖声明见 `package.json`（均为 npm 上的 MIT 包）：

| 包 | 版本 | 说明 |
| --- | --- | --- |
| `dsh-connect-workbuddy` | ^5.43.3 | WorkBuddy 连接器（独立 OAuth、并发续期修复） |
| `dsh-connect-trae` | ^4.20.2 | Trae 连接器（agent-v3 传输，修复 `available_tool_list` 校验导致的 `4011 access_rejected`；桥侧以 `X-Harness: 0` 规避上游 `8000001` 主机能力校验） |

`bridge/connectors.mjs` 只从插件自己的 `node_modules/` 加载两个连接器，不依赖 DSH 的 profile 目录。

## 启动与面板注入

- 本组件已整合进统一插件 `better-kimi-codes`，由本地管理服务 `127.0.0.1:18930` 托管：打开或新建 Kimi Code 会话时，`better-kimi-codes` 的 hook 会拉起管理服务并自动启动已启用的组件（健康检查 `http://127.0.0.1:18931/healthz`）。
- 启用 / 停用、重启在会话顶部工具栏的「better-kimi-codes」面板中操作。
- `better-kimi-codes` 通过 WMI 无窗口启动管理服务，再由其启动本组件；Kimi Code 退出时管理服务会停止所有组件。
- 面板注入由 `better-kimi-codes` 统一负责（`node "$HOME/.kimi-code/plugins/managed/better-kimi-codes/scripts/install-panel.mjs"`，客户端更新后需要重新执行），支持 `--app <Kimi Code 客户端目录>` 或 `KIMI_CODE_DESKTOP_DIST`；移除用 `--uninstall`。注入后按 `Ctrl+R` 重载（macOS 快捷键未实测）。
- 手动启动桥：`node "$HOME/.kimi-code/plugins/managed/better-kimi-codes/components/workbuddy-links/bridge/server.mjs"`
- 状态：`node "$HOME/.kimi-code/plugins/managed/better-kimi-codes/components/workbuddy-links/bridge/status.mjs"`
- 日志：`~/.kimi-code/workbuddy-links/logs/bridge.log`（hook 日志：`~/.kimi-code/better-kimi-codes/logs/hook.log`）

## 数据位置与安全

- 状态：`~/.kimi-code/workbuddy-links/state.json`
- 凭据：`~/.kimi-code/workbuddy-links/credentials/`（每次写入前备份到 `backups/`）
- 日志：`~/.kimi-code/workbuddy-links/logs/`
- 备份：`~/.kimi-code/workbuddy-links/backups/`
- 桥只监听 `127.0.0.1`，`/api/*` 需要本地随机 Bearer token，并拒绝非本机浏览器 `Origin`；凭据与状态不会写入本仓库。

## 文件

| 文件 | 说明 |
| --- | --- |
| `kimi.plugin.json` | 插件清单（hooks / 命令 / 技能 / locales） |
| `locales/` | 插件卡片显示名与简介（zh-CN / en-US） |
| `hooks/ensure-bridge.mjs` | 会话开始时拉起桥 |
| `bridge/server.mjs` | 本地桥：`/<provider>/v1/*` + `/api/*`（供面板调用） |
| `bridge/workbuddy.mjs` | WorkBuddy 国内 / 国际 provider |
| `bridge/trae.mjs` | Trae 国内 provider（OAuth / IDE 登录 / 续期 / 转发 / 签到；agent-v3 原始流守卫） |
| `bridge/trae-oauth.mjs` | Trae 浏览器 OAuth 登录流程 |
| `bridge/trae-crypto.mjs` | Trae `storage.json` 加解密 |
| `bridge/checkin.mjs` | 每日自动签到调度与状态 |
| `bridge/connectors.mjs` | 从 `node_modules` 加载两个连接器 |
| `bridge/sync.mjs` / `sync-models.mjs` | 生成 / 写入 `config.toml` 模型块 |
| `bridge/status.mjs` | 命令行状态输出 |
| `panel/` | 右侧停靠面板与输入框账号胶囊（panel.css / panel.js / overlay-helper.js） |
| `mcp/image-server.mjs` | 生图 / 改图 MCP 服务（stdio，向 agent 暴露 `list_image_models` / `generate_image` / `edit_image`） |

## 性能说明

- **面板 DOM 监听**：`MutationObserver` 只观察 `.composer` 与 `.model-pill` 容器（每 1.5 秒随 composer 重建重新绑定），不再监听整个页面；流式输出聊天内容时不会触发 composer 侧回调。
- **输入框轮询**：`composerTick` 每 1500ms 检查一次（页面隐藏时跳过），账号/模型标签按 8 秒与 5 分钟 TTL 缓存；`poll()` 每 10 秒刷新状态、积分（桥端 60 秒缓存）与签到状态。
- **桥转发**：SSE 扫描按行单次切片处理，避免大字符串反复复制；非流式改写直接修改解析对象后再序列化，减少整对象展开复制。
- **实测**：桥重启后常驻内存约 160–200 MB（优化前运行 1.5 小时后可达 350–480 MB），空闲 CPU 约 0.6–2%。

## 已知限制

- 面板依赖 Kimi Code 当前的页面结构（`.chat-header .ch-toggles`、`.composer .model-pill` 等），客户端大版本更新后可能需要适配并重新注入。
- Trae CN 上游会对 agent-v3 请求校验主机 `exec_tools` 能力（`Trae code 8000001`）；桥已统一以 `X-Harness: 0` 发送请求规避，若上游再次调整协议可能需要同步更新。
- Windows 已实测；macOS / Linux 未在真实设备验证。
- 面板脚本中的端口固定为默认 `18931`；如修改 `WORKBUDDY_LINKS_PORT`，需要同步调整面板。
