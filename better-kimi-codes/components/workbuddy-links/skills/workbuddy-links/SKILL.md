---
name: workbuddy-links
description: WorkBuddy（国内/国际）、Trae 国内与 OpenCode / OpenCode Go / AMD Token Factory 模型链路；桌面端右侧「平台聚合」面板按平台与渠道分组，用于登录、切换账号与模型开关，显示各账号剩余积分、免费模型额度与 OpenCode Go 用量状态。
---

# 平台聚合

本地桥把六个模型渠道接入 Kimi Code（面板用平台下拉菜单分为 WorkBuddy / Trae / OpenCode / AMD Token Factory 四个平台）：

- `workbuddy-cn` — WorkBuddy 国内
- `workbuddy-global` — WorkBuddy 国际
- `trae-cn` — Trae 国内
- `opencode` — OpenCode（按量计费，默认仅启用免费模型）
- `opencode-go` — OpenCode Go（显示 5 小时 / 本周 / 本月用量进度）
- `amd` — AMD Token Factory（免费模型）

设置面板：Kimi Code 桌面端窗口右侧「平台聚合」停靠面板（可折叠为右缘把手）

状态命令：

```sh
node "$HOME/.kimi-code/plugins/managed/better-kimi-codes/components/workbuddy-links/bridge/status.mjs"
```

图片生成（仅 WorkBuddy 国内 / 国际渠道）：

- 当用户要求生成或修改图片时，使用本插件提供的 MCP 工具：
  - `mcp__plugin-better-kimi-codes_workbuddy-image__list_image_models` — 查看可用的生图 / 改图媒体模型（不消耗积分）；
  - `mcp__plugin-better-kimi-codes_workbuddy-image__generate_image` — 文生图（`prompt` 必填，可选 `provider`、`model`、`size`、`accountId`、`outDir`）；
  - `mcp__plugin-better-kimi-codes_workbuddy-image__edit_image` — 改图 / 图生图（`prompt` + `images` 本地路径 / data URL / URL）。
- 工具返回保存到本地的图片路径（默认 `~/Pictures/workbuddy-images`），可直接用文件读取工具查看或发给用户。
- 生图可以选模型：`generate_image` / `edit_image` 的 `model` 参数（工具 schema 的 enum 会动态列出当前可用模型）。国际 `hy-image-3.5` 文生图 + 改图（实测约 3 积分/张）；国内 `hunyuan-image-alpha` 文生图、`hunyuan-image-v3.0` 无水印文生图（约 11 积分/张）、`hunyuan-image-alpha-edit` 改图。不传 model 时使用用户在平台聚合面板「生图」页设置的全局默认模型（未设置则用渠道默认）；只传 model 会自动推断渠道。生图使用当前选中的 WorkBuddy 账号并消耗其积分，实际消耗以工具返回的 `credit` 为准；调用前若不确定用户想用哪个渠道 / 模型，先说明再调用。
- 工具不可用（例如插件刚更新还未重启 Kimi Code）时，可让用户按 Ctrl+R 或重启客户端；也可直接调用桥接口（`GET http://127.0.0.1:18931/api/images/models`、`POST /api/images/generate`、`POST /api/images/edit`，Bearer token 取自 `~/.kimi-code/workbuddy-links/state.json` 的 `token`）。

约定：

- 登录由用户在右侧面板中手动完成（WorkBuddy 登录；Trae 用「浏览器登录 / 无痕登录」走浏览器 OAuth，或在 IDE 登录后点「检测登录」采集 IDE 登录态；OpenCode / OpenCode Go / AMD 复用 `~/.local/share/opencode/auth.json` 的登录态，Key 过期时在面板点「更新密钥」粘贴新 Key，自动备份并写回 auth.json）。
- 切换账号用面板中的账号下拉框。Trae 的「浏览器登录 / 无痕登录」账号由桥自己完成 OAuth 授权并各自持有独立合成设备（`credentials/trae/devices.json` 中 `identitySource: "oauth"`），多个账号可同时有效；添加另一个账号用「无痕登录」在无痕窗口登录。同一个账号不要同时在 Trae IDE 登录（上游同一账号单会话，会互踢）。IDE「检测登录」来源的账号只在 IDE 当前登录的账号有效：IDE 换号后旧账号标红「登录失效」并显示上次成功读数，需在 IDE 重新登录后点「检测登录」，或改用浏览器/无痕登录建立独立会话。已失效账号不能切为当前计费账号。
- 输入框旁（模型按钮左侧）的账号胶囊可为当前对话单独绑定账号，选其它平台账号时会先持久化切换当前会话模型（`POST /sessions/<id>/profile`），成功后再写入会话绑定；新会话无 session id 时绑定写入 `state.json.pendingAccounts`，首条请求继承。（按 `prompt_cache_key` 会话 id 存于 `state.json.sessions[sessionId].accounts`，下拉按 WorkBuddy 国内/国际、Trae 国内边框卡片分组）；侧栏当前账号只是全局默认，切换它不影响已绑定会话，正在跑任务的会话保持原账号。绑定账号失效时该会话请求返回 409 并提示重选。
- 积分进入 Kimi Code 后自动拉取（面板收起也会拉，四个平台都会刷新）；桥启动后每天自动签到（`state.json.checkin` 记录结果），面板顶部的签到按钮（日历 SVG + 状态文字）可手动检查，绿色表示已签到、红色表示签到失败、旋转表示签到中。
- 面板显示当前账号的剩余积分（约 60 秒缓存，点积分行右侧的刷新 SVG 图标按钮可强制重读）；读取遇到 401 会先尝试续期一次，仍失败则账号标记「登录失效」，说明登录/刷新令牌均已失效，需要在对应客户端重新登录。失效账号显示最后一次成功读到的积分（`credentials/trae/last-credits.json`，界面标注「上次读数」）。免费模型（倍率 0）的额度按账号记录（`freeQuota[provider][accountId][modelId]`）：不再显示「免额用尽」文字标签与「将到期」提示；模型列表、会话模型选择浮层与输入框模型胶囊按当前账号的额度记录标注（额度用完的模型倍率标记显示 `GONE`、模型名为红色，悬停不填充红色背景，悬停提示显示已用百分比与重置时间），会话模型选择浮层里的免额用尽标记只按当前会话实际使用的账号判断；额度耗尽既可能体现在响应的 `usage.quota=100%`，也可能表现为上游错误（如 WorkBuddy 的 `429 / code 6004 usage exceeds frequency limit … reset at … UTC+8`），两者都会按账号记录并解析重置时间。切换账号不清除其它账号的记录，重新登录该账号才清空它的记录。
- 不要在未得到用户确认时自动登录或删除账号。
- 桌面端统一插件 `better-kimi-codes` 管理该组件的启停；若桥未运行，可在会话顶部工具栏「better-kimi-codes」面板中重新启用或重启，或重启 Kimi Code / 按 Ctrl+R 重载。
