# workbuddy-links

把 **WorkBuddy（国内 / 国际）** 与 **Trae 国内** 的模型通道接入 Kimi Code 的本地插件。

- 本地桥只监听 `127.0.0.1:18931`，只做模型转发；工具调用与上下文由 Kimi Code 完成。
- 设置入口是 Kimi Code 桌面端窗口右侧的「WorkBuddy / Trae」停靠面板（可折叠为右缘把手），不需要打开浏览器管理页。
- 面板显示每个账号的剩余积分（WorkBuddy 与 Trae 均读取上游只读用量接口，约 60 秒缓存，可点「刷新」强制读取）；进入 Kimi Code 后即使面板收起，也会在桥就绪后自动拉取三个平台的积分并约每 60 秒刷新一次。读取积分遇到 401 时会先尝试续期一次，仍失败则该账号标记「登录失效」（刷新令牌也已失效，需要到 Trae IDE 或 WorkBuddy 重新登录后再点对应按钮）。
- **每日自动签到**：桥启动后如果今天还没签到，会自动为 `workbuddy-cn`、`workbuddy-global`、`trae-cn` 的全部账号执行一次每日签到（已签跳过）；桥常驻跨天后也会自动执行当天签到。失败账号当天最多自动补试 3 次（间隔 10 / 30 分钟），结果写入 `state.json` 的 `checkin` 字段（不保存 token）。面板顶部勾选图标可手动立即检查/重试（失败时显示红点），账号行用绿点/红点标示今日签到成功/失败（悬停看奖励或失败原因），不会增加额外小字。接口：`GET /api/checkin/status`、`POST /api/checkin/run`。
- Trae 有两种加账号方式：
  - **浏览器登录 / 无痕登录**（推荐）：桥内自己走 Trae 原生浏览器 OAuth 授权（PKCE + 回环回调 `127.0.0.1:17388/authorize`），为每个账号生成独立的合成设备身份（EC P-256 密钥对、15 位 deviceId、32 位 machineId，存在 `credentials/trae/devices.json`，`identitySource: "oauth"`），用 AuthCode 在 `/trae/api/v3/oauth/ExchangeToken` 换取令牌并用 `GetUserInfo` 的 `UIDFusionInfo` 对齐账号 id，凭据存入 `credentials/trae/cn.json`。这样每个账号在 Trae 服务端是不同设备上的独立会话，**可同时保持多个账号有效**。默认「浏览器登录」复用当前浏览器已登录的 Trae 账号；添加其他账号用「无痕登录」（无痕窗口打开授权页，里面登录另一个账号）。回环回调收不到时可在面板粘贴登录后的回调链接完成。登录成功后自动切换为新账号。协议参考 `smart-open/TraeWorkAssistant`，`~/.kimi-code/workbuddy-links/trae-oauth.json` 可覆盖 `clientId/pluginVersion/appVersion/loopbackPort/host` 等常量。
  - **检测登录**：采集 Trae IDE 当前登录态。Trae 同一账号是单会话——同一个账号在 IDE 登录会顶掉桥里的 OAuth 会话（反之亦然），且 IDE 换号会吊销旧账号，所以 IDE 来源的账号只在当前登录的账号有效，失效的标红「登录失效」并显示上次读数（`credentials/trae/last-credits.json`）。
- Trae 的 OAuth 来源账号续期时用各自合成设备的 `DeviceProof`（`~/.kimi-code/workbuddy-links/trae-oauth.json` 可配置常量）；IDE 来源账号仍遵循：IDE 运行时桥只读不续期，IDE 关闭时桥可续期并写回 IDE 的 `storage.json`。
- 输入框旁的账号胶囊（模型选择按钮左侧）：为**当前对话**单独指定计费账号；选择其它平台的账号时会先通过 Kimi Code 应用自身的模型设置把当前会话模型持久化到服务端（`POST /sessions/<id>/profile`，新会话则写入草稿模型），成功后才绑定账号并把模型切到该平台（新会话绑定写入 `pendingAccounts`，首条请求到来时继承）。按请求里的 `prompt_cache_key`（会话 id）绑定，保存在 `state.json` 的 `sessions[sessionId].accounts[providerId]`。下拉按「WorkBuddy 国内 / WorkBuddy 国际 / Trae 国内」分组列出全部账号（含剩余积分、登录失效/免额用尽标记），可选「跟随默认」。侧栏「当前账号」仍是全局默认，其它会话和侧栏切换互不影响；正在跑任务的会话保持自己的绑定账号。桥为被绑定的账号懒创建独立转发通道（每个账号一条本地 shim）。绑定账号失效或不存在时，该会话请求直接报错（409 `session_account_invalid`）并提示重选，不会静默换号。
- 免费模型（倍率 0）的额度按**账号**记录（`state.json` 的 `freeQuota[provider][accountId][modelId]`，来自上游响应 `usage.quota`，含重置时间；免费模型额度用完时上游有时不回 `usage.quota=100%` 而直接报错，如 WorkBuddy 的 `429 / code 6004`「usage exceeds frequency limit … reset at … UTC+8」，桥会按账号把该模型记为 100% 并解析重置时间；错误文案明确提到免费额度用尽的也同样处理）。某账号有任一免费模型额度用完（100%）时，当前账号行和账号下拉里该账号会显示红色「免额用尽」徽标（悬停看具体模型和重置时间），模型列表里的免费模型行按当前选中账号显示「免费 · 已用 x% / 免费额度已用完」。切换账号不会清掉其它账号的读数，只有该账号重新登录时才清空它的记录；重置时间过后自动失效。
- WorkBuddy 用**独立扫码登录**（自己的 OAuth 会话），不与 WorkBuddy 桌面端共用 refresh token。
- 凭据在 `~/.kimi-code/workbuddy-links/credentials/`，每次写入前备份到 `~/.kimi-code/workbuddy-links/backups/`。

## 依赖

需要 **Node.js 22.19+ 或 24+**（连接器声明的引擎版本）。插件源码不包含 `node_modules/`，首次安装后在插件目录执行：

```sh
npm install --omit=dev --no-audit --no-fund
```

依赖声明见 `package.json`（均来自 npm，MIT 许可）：

| 包 | 版本 | 说明 |
| --- | --- | --- |
| `dsh-connect-workbuddy` | ^5.43.3 | 含 `#477` 规避说明（独立 OAuth、避免与桌面端共用账号）与并发续期修复 |
| `dsh-connect-trae` | ^4.20.1 | 修复 Trae CN 3.4.42/3.4.44 的 SOLO 主对话被拒（`4011 access_rejected [U002]`），改用 agent-v3 传输 |

两个连接器是 MIT 许可的第三方开源包（作者 dingminhua），它们声明的 peer 依赖（`@deepseek-ai/*`、`@earendil-works/pi-ai` 等）由 npm 自动安装。`bridge/connectors.mjs` 只从插件自己的 `node_modules/` 解析这两个连接器；DSH 的 profile 目录不参与查找，DSH 卸载后插件仍可运行（凭据在 `~/.kimi-code/workbuddy-links/`，与本机 DSH 无关）。

## 启动与右侧面板

- 打开 Kimi Code 并进入/新建会话 → `SessionStart` hook 自动拉起桥；发送第一条消息时 `UserPromptSubmit` hook 也会兜底检查一次。
- hook 通过 WMI（`Win32_Process.Create`）启动桥，避免桥被宿主进程的 Windows Job Object 连带杀掉；WMI 不可用时回退为 detached spawn。桥进程无窗口运行。
- hook 会把自己的 Kimi Code 主进程 PID 以 `--watch-pid` 传给桥；关掉 Kimi Code 后，桥在约 3 秒内自动退出（日志会写 `watched process ... exited; shutting down bridge`）。手动启动（不带 `--watch-pid`）的桥不会自动退出。
- 右侧面板：首次安装或 Kimi Code 客户端更新后执行

  ```sh
  node "$HOME/.kimi-code/plugins/managed/workbuddy-links/scripts/install-panel.mjs"
  ```

  它会复制面板到 `desktop-dist/wkbl/` 并在 `index.html` 注入 `/wkbl/loader.js`；随后按 `Ctrl+R` 重载客户端即可。移除用 `--uninstall`；支持 `--app <客户端目录>`。
- 手动启动桥：`node "$HOME/.kimi-code/plugins/managed/workbuddy-links/bridge/server.mjs"`
- 状态：`node "$HOME/.kimi-code/plugins/managed/workbuddy-links/bridge/status.mjs"`
- hook 日志：`~/.kimi-code/workbuddy-links/logs/hook.log`；桥日志：同目录 `bridge.log`（含崩溃/退出记录）

## 使用

1. 在 Kimi Code 桌面端右侧「WorkBuddy / Trae」面板中设置（顶部切换「国内 / 国际 / Trae」）：
   - 「当前账号」下方显示「剩余积分」，「刷新」可强制重新读取；展开账号下拉框可看到每个账号的剩余积分，并可直接切换账号；
   - WorkBuddy 国内 / 国际：点「扫码登录」，在浏览器打开链接完成登录，面板会自动更新；
   - Trae 国内：先在 Trae IDE 登录，再点「检测登录」（已登录的账号会自动导入）；
   - 「刷新令牌」「刷新模型」「同步到配置」按需使用；
   - 展开「模型与倍率」可查看每个模型的倍率（`免费` 或 `0.15×`）；免费模型的倍率标签会附带免费额度读数（如 `免费 · 已用 20%`），额度用完时显示红色「免费额度已用完」并在列表上方提示重置时间（额度读数来自免费模型响应的 `usage.quota`，随实际调用更新；切换账号后会重新采集）；用复选框多选，可把不需要的模型关闭（「全选 / 全不选 / 保存」），关闭的模型不会出现在 Kimi Code 的模型列表里，状态保存在 `state.json` 的 `disabledModels`。
2. 在 Kimi Code 模型选择器里选 `workbuddy-cn/<模型>`、`workbuddy-global/<模型>` 或 `trae-cn/<模型>`。模型显示名里带消费倍率（如 `DeepSeek-V4.1-Flash · 0.11×`、`Hy4.1 flash · 免费`）。
3. 模型倍率来自上游目录的 `creditMultiplier`。目录刷新（登录、刷新模型、桥启动）后桥会自动重写 `config.toml` 的模型块；也可点面板「同步到配置」或运行 `node bridge/sync-models.mjs`。Kimi Code 需要 `/reload` 或重启后才会显示新的显示名。

## 稳定性约定

- 桥是唯一的续期方；DSH 的两个连接器不再同时使用这些账号。
- 切换账号只改选择指针，不触发续期、不写其它账号。
- WorkBuddy：独立 OAuth，不与桌面端共享 refresh token。
- Trae：IDE 运行时桥只读 IDE 当前登录、不续期；IDE 关闭时才续期并写回 IDE 存储（同样的 AES 加密格式）。
- 每次写凭据前备份到 `~/.kimi-code/workbuddy-links/backups/`。
- 桥支持流式（SSE 透传）与非流式（聚合为 `chat.completion` JSON）两种请求。

## 文件

| 文件 | 说明 |
| --- | --- |
| `kimi.plugin.json` | Kimi Code 插件清单（SessionStart hook、命令、技能、locales） |
| `locales/` | 插件卡片的显示名/简介（zh-CN / en-US） |
| `hooks/ensure-bridge.mjs` | 会话开始时拉起桥（健康检查） |
| `bridge/server.mjs` | 本地桥：`/<provider>/v1/*` + `/api/*`（供右侧面板调用） |
| `bridge/workbuddy.mjs` | WorkBuddy 两个 region（独立 store + OAuth 扫码） |
| `bridge/trae.mjs` | Trae 国内（读 IDE 登录 + 应用感知续期 + 写回 + agent-v3 + 自动签到） |
| `bridge/checkin.mjs` | 三个平台的每日自动签到调度与状态持久化 |
| `bridge/trae-crypto.mjs` | Trae `storage.json` 加解密 |
| `bridge/connectors.mjs` | 从插件自带 `node_modules` 加载两个连接器（不再引用 DSH） |
| `bridge/status.mjs` | 命令行状态输出 |
| `bridge/sync.mjs` | 生成/写入 config.toml 模型块（含消费倍率显示名） |
| `bridge/sync-models.mjs` | 从实时目录重写 config.toml 的模型块的 CLI |
| `panel/` | 桌面端右侧停靠设置面板（loader.js / panel.css / panel.js） |
| `scripts/install-panel.mjs` | 把右侧面板注入 Kimi Code 桌面端（`--uninstall` 移除） |

## 数据位置

- 状态：`~/.kimi-code/workbuddy-links/state.json`（端口/令牌/当前选择）
- 凭据：`~/.kimi-code/workbuddy-links/credentials/`
- 日志：`~/.kimi-code/workbuddy-links/logs/bridge.log`
- 备份：`~/.kimi-code/workbuddy-links/backups/`
