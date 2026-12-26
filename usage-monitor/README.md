# usage-monitor（用量监控）

统计 `~/.kimi-code/sessions` 下的会话日志，在 Kimi Code 桌面端展示 token 用量与当前会话指标。

## 功能

- **左侧侧栏底部「用量监控」面板**：累计 / 今日 Token（单位自动 K/M/B）、输入 / 输出、会话数、平均首 token 延迟、生成速度、近 7 天趋势；进入 Kimi Code 后自动刷新。
- **会话窗口上方「本会话」统计条**：总 Token、输入、输出、缓存命中率、上下文占用（带进度条）、首 token、速度、轮次 / 步数。
- 只读本地会话文件，不上传任何数据。

## 运行方式

- 本地只读服务：`http://127.0.0.1:18932`（`USAGE_MONITOR_PORT` 可改端口）。
- `SessionStart` / `UserPromptSubmit` / `Stop` hook 在会话事件时自动拉起服务（Windows 用 WMI 无窗口启动，其他平台 detached spawn）。
- 状态目录：`~/.kimi-code/usage-monitor/`（`active.json` 记录最近会话 cwd）。

## 安装与注入

在仓库根目录执行 `node scripts/install.mjs usage-monitor`，或手动：

```sh
node "$HOME/.kimi-code/plugins/managed/usage-monitor/scripts/install-panel.mjs"
# 卸载
node "$HOME/.kimi-code/plugins/managed/usage-monitor/scripts/install-panel.mjs" --uninstall
```

支持 `--app <Kimi Code 客户端目录>` 或环境变量 `KIMI_CODE_DESKTOP_DIST` 指定客户端位置；注入后按 Ctrl+R（macOS Cmd+R）重载。

## 命令行摘要

```sh
node "$HOME/.kimi-code/plugins/managed/usage-monitor/bin/summary.mjs"
```

## 文件

| 文件 | 说明 |
| --- | --- |
| `kimi.plugin.json` | 插件清单（hooks / 命令 / 技能） |
| `lib/collect.mjs` | 读取会话日志并聚合统计 |
| `server/server.mjs` | 本地只读 HTTP 服务（`/api/health`、`/api/summary`、`/api/sessions`、`/api/session/:id`） |
| `hooks/on-event.mjs` | 会话事件 hook：记录 active 会话并拉起服务 |
| `panel/` | 左侧侧栏面板 + 会话顶部统计条（loader.js / panel.js / panel.css） |
| `scripts/install-panel.mjs` | 注入 / 卸载面板 |
| `bin/summary.mjs` | 命令行摘要 |
